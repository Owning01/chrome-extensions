import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import '../../home/view_models/sites_viewmodel.dart';

// Sin MutationObserver: solo override de window.open + intercept de clicks.
// Costo ~cero en páginas con DOM mutando (antes el observer quemaba CPU).
const _blockerJs = '''
(function(){
  try{var n=function(){return null;};window.open=n;
    try{Object.defineProperty(window,"open",{value:n,writable:false,configurable:true});}catch(e){}
  }catch(e){}
  try{var c=document.createElement("style");
    c.textContent='iframe[src*="pop"],iframe[src*="ads"],div[id^="popunder"],div[class*="popunder"]{display:none!important;}';
    (document.head||document.documentElement).appendChild(c);}catch(e){}
  function k(e){try{var a=e.target&&e.target.closest?e.target.closest("a[target]"):null;
    if(a){e.preventDefault();e.stopImmediatePropagation();}}catch(x){}}
  window.addEventListener("click",k,true);
  window.addEventListener("auxclick",k,true);
})();
''';

// Dominios de publicidad/trackers: se bloquean incluso en subframes para
// no descargarlos (gran parte de la lentitud). Nunca incluye al sitio raíz.
const _adMarkers = <String>{
  'doubleclick',
  'googlesyndication',
  'googleadservices',
  'googletagmanager',
  'googletagservices',
  'google-analytics',
  'adservice',
  'amazon-adsystem',
  'adnxs',
  'criteo',
  'taboola',
  'outbrain',
  'revcontent',
  'mgid',
  'pubmatic',
  'rubiconproject',
  'openx',
  'moatads',
  'exoclick',
  'exosrv',
  'juicyads',
  'adsterra',
  'propeller',
  'hilltopads',
  'adcash',
  'clickadu',
  'adcolony',
  'applovin',
  'unityads',
  'vungle',
  'chartboost',
  'ironsource',
  'mopub',
  'popads',
  'popcash',
  'trafficjunky',
  'adsupply',
  'zedo',
  'smartadserver',
  'adform',
  'bidswitch',
  'triplelift',
  'sharethrough',
  'indexww',
  'casalemedia',
  'spotxchange',
  'freewheel',
  'hotjar',
  'mixpanel',
  'fullstory',
};

String _hostOf(String url) {
  try {
    return Uri.parse(url).host.toLowerCase().replaceAll(RegExp(r'^www\.'), '');
  } catch (_) {
    return '';
  }
}

class BrowserView extends StatefulWidget {
  const BrowserView({super.key, required this.site});
  final String site;

  @override
  State<BrowserView> createState() => _BrowserViewState();
}

class _BrowserViewState extends State<BrowserView> {
  late final WebViewController _ctrl;
  late final String _rootHost;
  final Set<String> _sessionAllowed = {};

  // Notifiers aislados: el WebViewWidget nunca se reconstruye por progreso,
  // bloqueos o subtítulo (antes se reconstruía ~100 veces por página).
  final ValueNotifier<int> _progress = ValueNotifier(0);
  final ValueNotifier<int> _blocked = ValueNotifier(0);
  final ValueNotifier<String> _currentHost = ValueNotifier('');
  final ValueNotifier<String?> _fatalError = ValueNotifier(null);
  String _lastBlockedHost = '';
  DateTime _lastSnack = DateTime.fromMillisecondsSinceEpoch(0);

  String get _initialUrl =>
      widget.site.startsWith('http') ? widget.site : 'https://${widget.site}';

  @override
  void initState() {
    super.initState();
    _rootHost = _hostOf(_initialUrl);
    _currentHost.value = _rootHost;
    _ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onProgress: (p) {
            if (p != _progress.value) _progress.value = p;
          },
          onNavigationRequest: (req) {
            final url = req.url;
            if (url.startsWith('about:') ||
                url.startsWith('data:') ||
                url.startsWith('blob:')) {
              return NavigationDecision.navigate;
            }
            final host = _hostOf(url);
            if (host.isEmpty) return NavigationDecision.prevent;
            if (_isAllowed(host)) return NavigationDecision.navigate;
            if (_isAdHost(host)) {
              _onBlocked(host);
              return NavigationDecision.prevent;
            }
            // Subframes no publicitarios (CDNs del reproductor): dejar pasar
            // o el video se rompe.
            if (!req.isMainFrame) return NavigationDecision.navigate;
            _onBlocked(host);
            return NavigationDecision.prevent;
          },
          onPageStarted: (url) {
            unawaited(_ctrl.runJavaScript(_blockerJs));
            final h = _hostOf(url);
            if (h.isNotEmpty) _currentHost.value = h;
            _fatalError.value = null;
          },
          onPageFinished: (url) {
            unawaited(_ctrl.runJavaScript(_blockerJs));
            final h = _hostOf(url);
            if (h.isNotEmpty) _currentHost.value = h;
            _fatalError.value = null;
          },
          onWebResourceError: (err) {
            // Nuestros propios bloqueos llegan como ERR_BLOCKED_BY_CLIENT.
            if (err.errorCode == -8) return; // net::ERR_BLOCKED_BY_CLIENT
            if (err.isForMainFrame == true) {
              _fatalError.value = err.description;
            }
          },
          onHttpError: (err) {
            final host = _hostOf(err.request?.uri.toString() ?? '');
            if (host == _currentHost.value || host == _rootHost) {
              _fatalError.value = 'HTTP ${err.response?.statusCode}';
            }
          },
        ),
      );

    // Ajustes Android sin bloquear: firewall de popups + video fluido.
    final platform = _ctrl.platform;
    if (platform is AndroidWebViewController) {
      unawaited(platform.setMediaPlaybackRequiresUserGesture(false));
      unawaited(platform.setMixedContentMode(MixedContentMode.compatibilityMode));
      unawaited(platform.setGeolocationEnabled(false));
    }

    // Carga inmediata: antes se esperaba al User-Agent (+200ms) acá.
    unawaited(_ctrl.loadRequest(Uri.parse(_initialUrl)));
    // El parche de UA se aplica en segundo plano para próximas navegaciones.
    unawaited(_patchUserAgent());
  }

  Future<void> _patchUserAgent() async {
    try {
      final ua = await _ctrl.getUserAgent();
      if (ua != null && ua.contains('; wv')) {
        await _ctrl.setUserAgent(ua.replaceAll('; wv', ''));
      }
    } catch (_) {}
  }

  @override
  void dispose() {
    _progress.dispose();
    _blocked.dispose();
    _currentHost.dispose();
    _fatalError.dispose();
    super.dispose();
  }

  bool _isAllowed(String host) {
    if (host == _rootHost || host.endsWith('.$_rootHost')) return true;
    if (_rootHost.endsWith('.$host') || _rootHost == host) return true;
    if (_sessionAllowed.contains(host)) return true;
    return false;
  }

  static bool _isAdHost(String host) {
    for (final m in _adMarkers) {
      if (host.contains(m)) return true;
    }
    return false;
  }

  void _onBlocked(String host) {
    _blocked.value++;
    _lastBlockedHost = host;
    try {
      context.read<SitesViewModel>().registerBlocked();
    } catch (_) {}
    // Aviso throttled: como máximo 1 cada 3s.
    final now = DateTime.now();
    if (!mounted || now.difference(_lastSnack).inSeconds < 3) return;
    _lastSnack = now;
    ScaffoldMessenger.of(context).hideCurrentSnackBar();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text('⛔ ${_blocked.value} popups bloqueados (últ: $host)'),
        duration: const Duration(seconds: 2),
      ),
    );
  }

  Future<void> _openExternal() async {
    final uri = Uri.parse(_initialUrl);
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  void _retry() {
    _fatalError.value = null;
    unawaited(_ctrl.reload());
  }

  void _showBlockedInfo() {
    showModalBottomSheet(
      context: context,
      builder: (_) => StatefulBuilder(
        builder: (context, setSheet) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${_blocked.value} popups bloqueados',
                    style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                if (_lastBlockedHost.isNotEmpty)
                  Row(
                    children: [
                      Expanded(child: Text('Último: $_lastBlockedHost')),
                      FilledButton(
                        onPressed: () {
                          _sessionAllowed.add(_lastBlockedHost);
                          Navigator.pop(context);
                          unawaited(_ctrl.loadRequest(
                              Uri.parse('https://$_lastBlockedHost')));
                        },
                        child: const Text('Permitir'),
                      ),
                    ],
                  ),
                if (_sessionAllowed.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  const Text('Permitidos esta sesión:'),
                  for (final h in _sessionAllowed.toList())
                    Row(
                      children: [
                        Expanded(child: Text(h)),
                        IconButton(
                          icon: const Icon(Icons.close),
                          onPressed: () {
                            _sessionAllowed.remove(h);
                            setSheet(() {});
                          },
                        ),
                      ],
                    ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<bool> _onWillPop() async {
    if (await _ctrl.canGoBack()) {
      await _ctrl.goBack();
      return false;
    }
    return true;
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (await _onWillPop() && context.mounted) Navigator.pop(context);
      },
      child: Scaffold(
        appBar: AppBar(
          leading: IconButton(
            icon: const Icon(Icons.arrow_back),
            onPressed: () async {
              if (await _ctrl.canGoBack()) {
                await _ctrl.goBack();
              } else if (context.mounted) {
                Navigator.pop(context);
              }
            },
          ),
          title: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(widget.site,
                  style: const TextStyle(
                      fontSize: 14, overflow: TextOverflow.ellipsis)),
              ValueListenableBuilder<String>(
                valueListenable: _currentHost,
                builder: (_, host, child) => Text(host,
                    style: const TextStyle(
                        fontSize: 11, overflow: TextOverflow.ellipsis)),
              ),
            ],
          ),
          actions: [
            ValueListenableBuilder<int>(
              valueListenable: _blocked,
              builder: (_, n, child) => n == 0
                  ? const SizedBox.shrink()
                  : Padding(
                      padding: const EdgeInsets.only(right: 4),
                      child: GestureDetector(
                        onTap: _showBlockedInfo,
                        child: Chip(
                          label: Text('⛔ $n'),
                          visualDensity: VisualDensity.compact,
                        ),
                      ),
                    ),
            ),
            IconButton(
              icon: const Icon(Icons.refresh),
              onPressed: _retry,
            ),
          ],
          bottom: PreferredSize(
            preferredSize: const Size.fromHeight(2),
            child: ValueListenableBuilder<int>(
              valueListenable: _progress,
              builder: (_, p, child) => p >= 100
                  ? const SizedBox.shrink()
                  : LinearProgressIndicator(value: p / 100),
            ),
          ),
        ),
        // El WebView queda siempre montado: el error va como overlay para
        // no destruir y recrear la vista nativa (lento).
        body: SafeArea(
          child: Stack(
            children: [
              RepaintBoundary(child: WebViewWidget(controller: _ctrl)),
              ValueListenableBuilder<String?>(
                valueListenable: _fatalError,
                builder: (_, err, child) {
                  if (err == null) return const SizedBox.shrink();
                  return Container(
                    color: Theme.of(context).scaffoldBackgroundColor,
                    child: Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(Icons.cloud_off, size: 48),
                            const SizedBox(height: 16),
                            const Text('No se pudo cargar la página'),
                            const SizedBox(height: 4),
                            Text(err,
                                style: Theme.of(context).textTheme.bodySmall),
                            const SizedBox(height: 16),
                            FilledButton.icon(
                              onPressed: _retry,
                              icon: const Icon(Icons.refresh),
                              label: const Text('Reintentar'),
                            ),
                            const SizedBox(height: 8),
                            OutlinedButton.icon(
                              onPressed: _openExternal,
                              icon: const Icon(Icons.open_in_browser),
                              label: const Text('Abrir en Brave'),
                            ),
                          ],
                        ),
                      ),
                    ),
                  );
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}
