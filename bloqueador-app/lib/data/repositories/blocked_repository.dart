import '../services/blocked_storage.dart';

String normalize(String s) => s
    .toLowerCase()
    .trim()
    .replaceAll(RegExp(r'^https?://'), '')
    .replaceAll(RegExp(r'^www\.'), '')
    .split('/')[0];

class BlockedRepository {
  BlockedRepository({required this.storage});

  final BlockedStorage storage;

  Future<List<String>> getSites() => storage.load();
  Future<void> saveSites(List<String> sites) =>
      storage.save(sites.map(normalize).where((e) => e.isNotEmpty).toList());
  Future<int> getCount() => storage.loadCount();
  Future<void> bumpCount() => storage.incrementCount();
}
