import 'package:shared_preferences/shared_preferences.dart';

class BlockedStorage {
  static const _key = 'blocked_sites';
  static const _countKey = 'blocked_count';

  Future<List<String>> load() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getStringList(_key) ?? ['pelispedia.mov'];
  }

  Future<void> save(List<String> sites) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList(_key, sites);
  }

  Future<int> loadCount() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getInt(_countKey) ?? 0;
  }

  Future<void> incrementCount() async {
    final prefs = await SharedPreferences.getInstance();
    final c = prefs.getInt(_countKey) ?? 0;
    await prefs.setInt(_countKey, c + 1);
  }
}
