import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'data/repositories/blocked_repository.dart';
import 'data/services/blocked_storage.dart';
import 'ui/features/home/view_models/sites_viewmodel.dart';
import 'ui/features/home/views/home_view.dart';

void main() {
  runApp(const BloqueadorApp());
}

class BloqueadorApp extends StatelessWidget {
  const BloqueadorApp({super.key});

  @override
  Widget build(BuildContext context) {
    final repo = BlockedRepository(storage: BlockedStorage());
    return ChangeNotifierProvider(
      create: (_) => SitesViewModel(repo: repo)..load(),
      child: MaterialApp(
        title: 'Cine Gbro',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(useMaterial3: true, colorSchemeSeed: Colors.indigo),
        darkTheme: ThemeData(
          useMaterial3: true,
          colorSchemeSeed: Colors.indigo,
          brightness: Brightness.dark,
        ),
        home: const HomeView(),
      ),
    );
  }
}
