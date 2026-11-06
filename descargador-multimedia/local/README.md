# dm-local

Servidor local del Descargador Multimedia. Hace con `yt-dlp` y `ffmpeg` lo que
la extensión no puede hacer sola: bajar videos completos de YouTube y
convertirlos a MP3.

Escucha **sólo** en `127.0.0.1:8790`. No acepta conexiones de la red.

## Arrancar

```powershell
.\build.ps1
.\bin\dm-local.exe
```

Opciones:

```text
--port 8790        puerto
--dir <carpeta>    archivos temporales (por defecto %LocalAppData%\DescargadorMultimedia)
--ytdlp <ruta>     yt-dlp.exe
--ffmpeg <ruta>    ffmpeg.exe o su carpeta
--log <archivo>    log
```

## Rutas

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/health` | estado, versión y rutas de yt-dlp/ffmpeg |
| POST | `/jobs` | `{url, format:"mp4"\|"mp3", quality:"360".."1080"\|"best"}` |
| GET | `/jobs/{id}` | estado, avance, título y nombre final |
| GET | `/jobs/{id}/file` | entrega el archivo |
| DELETE | `/jobs/{id}` | cancela y borra |

Estados: `queued`, `running`, `done`, `error`.

## Probar a mano

```powershell
curl.exe http://127.0.0.1:8790/health
curl.exe -X POST http://127.0.0.1:8790/jobs -H "Content-Type: application/json" -d '{\"url\":\"https://www.youtube.com/watch?v=dQw4w9WgXcQ\",\"format\":\"mp4\",\"quality\":\"720\"}'
curl.exe http://127.0.0.1:8790/jobs/<id>
```

## Arranque automático

`instalar.ps1` crea un acceso directo en la carpeta de Inicio y arranca el
servidor ahora. `desinstalar.ps1` lo saca.
