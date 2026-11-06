// dm-local: servidor local del Descargador Multimedia.
//
// La extensión de Chrome no puede bajar videos largos de YouTube: sin token PO
// sólo recibe un fragmento. Este proceso hace el trabajo pesado con yt-dlp y
// ffmpeg, igual que y2mate pero en tu máquina.
//
// Escucha sólo en 127.0.0.1. No sale a la red salvo para bajar el video.
//
//	dm-local.exe --port 8790
//
// Rutas:
//
//	GET    /health              estado y rutas de yt-dlp/ffmpeg
//	POST   /jobs                {url, format:"mp4"|"mp3", quality:"360".."1080"|"best"}
//	GET    /jobs/{id}           estado, progreso, título y nombre final
//	GET    /jobs/{id}/file      entrega el archivo terminado
//	DELETE /jobs/{id}           cancela y borra
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

const version = "1.0.0"

var (
	flagPort   = flag.Int("port", 8790, "puerto local")
	flagDir    = flag.String("dir", "", "carpeta de trabajo (por defecto LocalAppData)")
	flagYtdlp  = flag.String("ytdlp", "", "ruta a yt-dlp.exe")
	flagFfmpeg = flag.String("ffmpeg", "", "ruta a ffmpeg.exe o a su carpeta")
	flagLog    = flag.String("log", "", "archivo de log (por defecto en la carpeta de trabajo)")
)

type Job struct {
	ID        string    `json:"id"`
	URL       string    `json:"url"`
	Format    string    `json:"format"`
	Quality   string    `json:"quality"`
	State     string    `json:"state"` // queued | running | done | error
	Stage     string    `json:"stage"`
	Progress  int       `json:"progress"`
	Title     string    `json:"title"`
	Filename  string    `json:"filename"`
	File      string    `json:"-"`
	Size      int64     `json:"size"`
	Error     string    `json:"error,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`

	cmd *exec.Cmd
}

type Server struct {
	mu     sync.Mutex
	jobs   map[string]*Job
	dir    string
	ytdlp  string
	ffmpeg string
	sem    chan struct{}
}

type jobView struct {
	ID       string `json:"id"`
	State    string `json:"state"`
	Stage    string `json:"stage"`
	Progress int    `json:"progress"`
	Title    string `json:"title"`
	Filename string `json:"filename"`
	Size     int64  `json:"size"`
	Error    string `json:"error,omitempty"`
}

func main() {
	flag.Parse()

	dir := *flagDir
	if dir == "" {
		base, err := os.UserCacheDir()
		if err != nil {
			base = os.TempDir()
		}
		dir = filepath.Join(base, "DescargadorMultimedia")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Fatalf("no puedo crear %s: %v", dir, err)
	}

	logPath := *flagLog
	if logPath == "" {
		logPath = filepath.Join(dir, "dm-local.log")
	}
	if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644); err == nil {
		log.SetOutput(io.MultiWriter(ignoreErrors{os.Stdout}, f))
		defer f.Close()
	}

	s := &Server{
		jobs:   map[string]*Job{},
		dir:    dir,
		ytdlp:  findYtdlp(*flagYtdlp),
		ffmpeg: findFfmpeg(*flagFfmpeg),
		sem:    make(chan struct{}, 2),
	}

	log.Printf("dm-local %s en http://127.0.0.1:%d", version, *flagPort)
	log.Printf("yt-dlp: %s", orDash(s.ytdlp))
	log.Printf("ffmpeg: %s", orDash(s.ffmpeg))
	log.Printf("carpeta: %s", dir)

	cleanOld(dir, 3*time.Hour)
	go func() {
		for range time.Tick(time.Hour) {
			cleanOld(dir, 3*time.Hour)
		}
	}()

	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/jobs", s.handleJobs)
	mux.HandleFunc("/jobs/", s.handleJob)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		cors(w, r)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprintf(w, "dm-local %s\n", version)
	})

	addr := "127.0.0.1:" + strconv.Itoa(*flagPort)
	srv := &http.Server{
		Addr:              addr,
		Handler:           logRequests(mux),
		ReadHeaderTimeout: 5 * time.Second,
	}
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "método no permitido", http.StatusMethodNotAllowed)
		return
	}
	cors(w, r)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      s.ytdlp != "" && s.ffmpeg != "",
		"version": version,
		"ytdlp":   s.ytdlp,
		"ffmpeg":  s.ffmpeg,
		"dir":     s.dir,
	})
}

func (s *Server) handleJobs(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cors(w, r)
		s.mu.Lock()
		list := make([]jobView, 0, len(s.jobs))
		for _, j := range s.jobs {
			list = append(list, view(j))
		}
		s.mu.Unlock()
		sort.Slice(list, func(a, b int) bool { return list[a].ID < list[b].ID })
		writeJSON(w, http.StatusOK, map[string]any{"jobs": list})
	case http.MethodPost:
		if !originOK(r) {
			http.Error(w, "origen no permitido", http.StatusForbidden)
			return
		}
		cors(w, r)
		var in struct {
			URL          string `json:"url"`
			Format       string `json:"format"`
			Quality      string `json:"quality"`
			AudioBitrate string `json:"audioBitrate"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "JSON inválido: " + err.Error()})
			return
		}
		in.URL = strings.TrimSpace(in.URL)
		if u, err := url.Parse(in.URL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "URL inválida"})
			return
		}
		if s.ytdlp == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "no encontré yt-dlp"})
			return
		}
		in.Format = strings.ToLower(in.Format)
		if in.Format != "mp3" && in.Format != "mp4" {
			in.Format = "mp4"
		}
		if in.Quality == "" {
			in.Quality = "best"
		}
		if in.AudioBitrate == "" {
			in.AudioBitrate = "192"
		}
		j := &Job{
			ID:        newID(),
			URL:       in.URL,
			Format:    in.Format,
			Quality:   in.Quality,
			State:     "queued",
			Stage:     "en cola",
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		}
		s.mu.Lock()
		s.jobs[j.ID] = j
		s.mu.Unlock()
		go s.run(j, in.AudioBitrate)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": j.ID})
	default:
		http.Error(w, "método no permitido", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleJob(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/jobs/")
	parts := strings.Split(rest, "/")
	id := parts[0]
	if id == "" {
		http.NotFound(w, r)
		return
	}

	if len(parts) == 2 && parts[1] == "file" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "método no permitido", http.StatusMethodNotAllowed)
			return
		}
		s.serveFile(w, r, id)
		return
	}
	if len(parts) != 1 {
		http.NotFound(w, r)
		return
	}

	switch r.Method {
	case http.MethodGet:
		cors(w, r)
		s.mu.Lock()
		j := s.jobs[id]
		var v jobView
		if j != nil {
			v = view(j)
		}
		s.mu.Unlock()
		if j == nil {
			writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "trabajo no encontrado"})
			return
		}
		writeJSON(w, http.StatusOK, v)
	case http.MethodDelete:
		if !originOK(r) {
			http.Error(w, "origen no permitido", http.StatusForbidden)
			return
		}
		cors(w, r)
		s.cancel(id)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		http.Error(w, "método no permitido", http.StatusMethodNotAllowed)
	}
}

func (s *Server) serveFile(w http.ResponseWriter, r *http.Request, id string) {
	s.mu.Lock()
	j := s.jobs[id]
	var path, name string
	if j != nil && j.State == "done" {
		path, name = j.File, j.Filename
	}
	s.mu.Unlock()
	if path == "" {
		http.Error(w, "archivo no listo", http.StatusNotFound)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		http.Error(w, "no puedo abrir el archivo", http.StatusNotFound)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(w, "no puedo leer el archivo", http.StatusInternalServerError)
		return
	}
	if name == "" {
		name = filepath.Base(path)
	}
	cors(w, r)
	w.Header().Set("Content-Type", contentTypeFor(name))
	w.Header().Set("Content-Disposition", contentDisposition(name))
	http.ServeContent(w, r, name, st.ModTime(), f)
}

func (s *Server) run(j *Job, audioBitrate string) {
	s.sem <- struct{}{}
	defer func() { <-s.sem }()

	s.update(j.ID, func(j *Job) {
		if j.State == "error" {
			return
		}
		j.State = "running"
		j.Stage = "preparando"
	})

	args := []string{
		"--no-playlist", "--newline", "--no-warnings", "--no-colors",
		"--print", "before_dl:__DM_TITLE__%(title)s",
	}
	if j.Format == "mp3" {
		args = append(args,
			"-x", "--audio-format", "mp3",
			"--audio-quality", audioBitrate+"K",
		)
	} else {
		args = append(args, "-f", videoSelector(j.Quality), "--merge-output-format", "mp4")
	}
	args = append(args, "-o", filepath.Join(s.dir, j.ID+".%(ext)s"), "--", j.URL)

	cmd := exec.Command(s.ytdlp, args...)
	// Sin ventana: yt-dlp y su ffmpeg son hijos del servidor y no deben abrir
	// consolas sobre el navegador del usuario.
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000, // CREATE_NO_WINDOW
	}
	env := os.Environ()
	if s.ffmpeg != "" {
		env = append(env, "PATH="+filepath.Dir(s.ffmpeg)+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	// yt-dlp es Python: sin esto, los títulos con acentos llegan en cp1252 y
	// se convierten en "�".
	env = append(env, "PYTHONIOENCODING=utf-8", "PYTHONUTF8=1")
	cmd.Env = env
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		s.fail(j.ID, err)
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		s.fail(j.ID, err)
		return
	}
	s.mu.Lock()
	j.cmd = cmd
	s.mu.Unlock()

	if err := cmd.Start(); err != nil {
		s.fail(j.ID, err)
		return
	}
	log.Printf("job %s: yt-dlp %s", j.ID, strings.Join(args, " "))

	done := make(chan struct{}, 2)
	scan := func(r io.Reader) {
		defer func() { done <- struct{}{} }()
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
		for sc.Scan() {
			s.consume(j.ID, fixEncoding(sc.Text()))
		}
	}
	go scan(stdout)
	go scan(stderr)
	<-done
	<-done

	err = cmd.Wait()
	if err != nil {
		s.mu.Lock()
		state := j.State
		s.mu.Unlock()
		if state == "error" { // cancelado a pedido
			return
		}
		s.fail(j.ID, fmt.Errorf("yt-dlp terminó con error: %v", err))
		return
	}

	ext := ".mp4"
	if j.Format == "mp3" {
		ext = ".mp3"
	}
	path := filepath.Join(s.dir, j.ID+ext)
	if _, err := os.Stat(path); err != nil {
		// yt-dlp pudo elegir otro contenedor.
		for _, alt := range []string{".mkv", ".webm", ".m4a", ".mp4", ".mp3"} {
			p := filepath.Join(s.dir, j.ID+alt)
			if _, err := os.Stat(p); err == nil {
				path, ext = p, alt
				break
			}
		}
	}
	st, err := os.Stat(path)
	if err != nil {
		s.fail(j.ID, fmt.Errorf("no encontré el archivo final"))
		return
	}

	s.mu.Lock()
	j.State = "done"
	j.Stage = "listo"
	j.Progress = 100
	j.File = path
	j.Size = st.Size()
	if j.Filename == "" {
		j.Filename = filepath.Base(path)
	}
	if !strings.HasSuffix(strings.ToLower(j.Filename), ext) {
		j.Filename = strings.TrimSuffix(j.Filename, filepath.Ext(j.Filename)) + ext
	}
	j.UpdatedAt = time.Now()
	s.mu.Unlock()
	log.Printf("job %s: listo %s (%d bytes)", j.ID, j.Filename, st.Size())
}

var progressRe = regexp.MustCompile(`^\[download\]\s+([0-9]+(?:\.[0-9]+)?)%`)

func (s *Server) consume(id, line string) {
	line = strings.TrimSpace(line)
	if line == "" {
		return
	}
	if strings.HasPrefix(line, "__DM_TITLE__") {
		title := strings.TrimSpace(strings.TrimPrefix(line, "__DM_TITLE__"))
		if title != "" {
			s.update(id, func(j *Job) {
				j.Title = title
				if j.Filename == "" {
					ext := ".mp4"
					if j.Format == "mp3" {
						ext = ".mp3"
					}
					j.Filename = safeName(title) + ext
				}
			})
		}
		return
	}
	if m := progressRe.FindStringSubmatch(line); m != nil {
		pct, _ := strconv.ParseFloat(m[1], 64)
		s.update(id, func(j *Job) {
			j.Stage = "descargando"
			// El 90% es la descarga; el resto es unir o convertir.
			if j.Progress < 90 {
				j.Progress = int(pct * 0.9)
			}
		})
		return
	}
	if strings.Contains(line, "[Merger]") {
		s.update(id, func(j *Job) { j.Stage = "uniendo audio y video"; j.Progress = 95 })
		return
	}
	if strings.Contains(line, "[ExtractAudio]") {
		s.update(id, func(j *Job) { j.Stage = "convirtiendo a MP3"; j.Progress = 95 })
		return
	}
}

func (s *Server) update(id string, fn func(*Job)) {
	s.mu.Lock()
	if j, ok := s.jobs[id]; ok {
		fn(j)
		j.UpdatedAt = time.Now()
	}
	s.mu.Unlock()
}

func (s *Server) fail(id string, err error) {
	s.mu.Lock()
	if j, ok := s.jobs[id]; ok && j.State != "error" {
		j.State = "error"
		j.Stage = "error"
		j.Error = err.Error()
		j.UpdatedAt = time.Now()
	}
	s.mu.Unlock()
	log.Printf("job %s: ERROR %v", id, err)
}

func (s *Server) cancel(id string) {
	s.mu.Lock()
	j := s.jobs[id]
	if j != nil {
		j.State = "error"
		j.Stage = "cancelado"
		j.Error = "cancelado"
		j.UpdatedAt = time.Now()
		if j.cmd != nil && j.cmd.Process != nil {
			j.cmd.Process.Kill()
		}
	}
	s.mu.Unlock()
}

func view(j *Job) jobView {
	return jobView{
		ID: j.ID, State: j.State, Stage: j.Stage, Progress: j.Progress,
		Title: j.Title, Filename: j.Filename, Size: j.Size, Error: j.Error,
	}
}

func videoSelector(quality string) string {
	// avc1 primero: H.264 se reproduce en cualquier parte. Si no hay, cae a
	// lo mejor disponible.
	q := ""
	if quality != "" && quality != "best" {
		if n, err := strconv.Atoi(quality); err == nil && n >= 144 && n <= 4320 {
			q = fmt.Sprintf("[height<=%d]", n)
		}
	}
	return fmt.Sprintf("bv*%s[vcodec^=avc1]+ba[acodec^=mp4a]/bv*%s+ba/b%s", q, q, q)
}

func findYtdlp(explicit string) string {
	if p := resolveTool(explicit, "yt-dlp"); p != "" {
		return p
	}
	home, _ := os.UserHomeDir()
	cands := []string{
		`G:\Dev\Python311\Scripts\yt-dlp.exe`,
		filepath.Join(home, `AppData\Local\Programs\yt-dlp\yt-dlp.exe`),
		filepath.Join(home, `scoop\shims\yt-dlp.exe`),
		`C:\ProgramData\chocolatey\bin\yt-dlp.exe`,
	}
	for _, c := range cands {
		if fileExists(c) {
			return c
		}
	}
	return ""
}

func findFfmpeg(explicit string) string {
	if p := resolveTool(explicit, "ffmpeg"); p != "" {
		return p
	}
	home, _ := os.UserHomeDir()
	cands := []string{
		`G:\Proyectos\_herramientas\ffmpeg\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe`,
		filepath.Join(home, `AppData\Local\Microsoft\WinGet\Links\ffmpeg.exe`),
		`C:\ffmpeg\bin\ffmpeg.exe`,
	}
	for _, c := range cands {
		if fileExists(c) {
			return c
		}
	}
	return ""
}

func resolveTool(explicit, name string) string {
	if explicit == "" {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
		return ""
	}
	p := explicit
	if st, err := os.Stat(p); err == nil && st.IsDir() {
		p = filepath.Join(p, name+".exe")
	}
	if fileExists(p) {
		return p
	}
	return ""
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func newID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(b)
}

// cp1252 cubre los bytes 0x80-0x9F, que Latin-1 no define.
var cp1252 = [32]rune{
	'€', '\u0081', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u008D', 'Ž', '\u008F',
	'\u0090', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u009D', 'ž', 'Ÿ',
}

// yt-dlp escribe en la página de códigos de Windows cuando no hay consola.
// Si el texto no es UTF-8 válido, se interpreta como cp1252.
func fixEncoding(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	var b strings.Builder
	for _, c := range []byte(s) {
		if c >= 0x80 && c <= 0x9F {
			b.WriteRune(cp1252[c-0x80])
		} else {
			b.WriteRune(rune(c))
		}
	}
	return b.String()
}

func safeName(s string) string {
	s = strings.TrimSpace(s)
	var b strings.Builder
	for _, r := range s {
		if strings.ContainsRune(`\/:*?"<>|`, r) || r < 32 {
			b.WriteRune('_')
		} else {
			b.WriteRune(r)
		}
	}
	out := strings.TrimSpace(b.String())
	rs := []rune(out)
	if len(rs) > 110 {
		out = string(rs[:110])
	}
	if out == "" {
		out = "video"
	}
	return out
}

func contentTypeFor(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp3":
		return "audio/mpeg"
	case ".m4a":
		return "audio/mp4"
	case ".webm":
		return "video/webm"
	case ".mkv":
		return "video/x-matroska"
	default:
		return "video/mp4"
	}
}

func contentDisposition(name string) string {
	ascii := strings.Map(func(r rune) rune {
		if r < 128 && r != '"' && r != '\\' {
			return r
		}
		return '_'
	}, name)
	return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, ascii, url.PathEscape(name))
}

func cleanOld(dir string, maxAge time.Duration) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	now := time.Now()
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasSuffix(name, ".log") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if now.Sub(info.ModTime()) > maxAge {
			os.Remove(filepath.Join(dir, name))
		}
	}
}

func cors(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if origin != "" && originOK(r) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
	} else {
		w.Header().Set("Access-Control-Allow-Origin", "*")
	}
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Access-Control-Request-Private-Network")
	// Chrome puede exigir este encabezado cuando una extensión llama a loopback.
	if r.Header.Get("Access-Control-Request-Private-Network") == "true" {
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
	}
	w.Header().Set("Vary", "Origin")
}

func originOK(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	return strings.HasPrefix(o, "chrome-extension://") ||
		strings.HasPrefix(o, "http://127.0.0.1") ||
		strings.HasPrefix(o, "http://localhost")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			if !originOK(r) {
				http.Error(w, "origen no permitido", http.StatusForbidden)
				return
			}
			cors(w, r)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		start := time.Now()
		next.ServeHTTP(w, r)
		log.Printf("%s %s (%s)", r.Method, r.URL.Path, time.Since(start).Round(time.Millisecond))
	})
}

type ignoreErrors struct{ w io.Writer }

func (i ignoreErrors) Write(p []byte) (int, error) {
	i.w.Write(p)
	return len(p), nil
}

func orDash(s string) string {
	if s == "" {
		return "(no encontrado)"
	}
	return s
}
