import 'dart:async';

import 'package:flutter/foundation.dart';
import '../../../../data/repositories/blocked_repository.dart';

class SitesViewModel extends ChangeNotifier {
  SitesViewModel({required this.repo});

  final BlockedRepository repo;

  List<String> _sites = ['pelispedia.mov'];
  List<String> get sites => _sites;

  int _blockedCount = 0;
  int get blockedCount => _blockedCount;

  bool _loading = true;
  bool get loading => _loading;

  Future<void> load() async {
    _sites = await repo.getSites();
    _blockedCount = await repo.getCount();
    _loading = false;
    notifyListeners();
  }

  Future<void> add(String raw) async {
    final v = raw.toLowerCase().trim().replaceAll(RegExp(r'^https?://'), '').replaceAll(RegExp(r'^www\.'), '').split('/')[0];
    if (v.isEmpty || _sites.contains(v)) return;
    _sites = [..._sites, v];
    await repo.saveSites(_sites);
    notifyListeners();
  }

  Future<void> remove(String site) async {
    _sites = _sites.where((s) => s != site).toList();
    await repo.saveSites(_sites);
    notifyListeners();
  }

  Future<void> refreshCount() async {
    _blockedCount = await repo.getCount();
    notifyListeners();
  }

  DateTime _lastNotify = DateTime.fromMillisecondsSinceEpoch(0);

  Future<void> registerBlocked() async {
    _blockedCount++;
    // Fire-and-forget: no frena el WebView esperando al storage.
    unawaited(repo.bumpCount());
    // Throttle: notifica como máximo 1 vez por segundo para no rebuildar
    // la home en ráfagas de popups.
    final now = DateTime.now();
    if (now.difference(_lastNotify).inMilliseconds > 1000) {
      _lastNotify = now;
      notifyListeners();
    }
  }
}
