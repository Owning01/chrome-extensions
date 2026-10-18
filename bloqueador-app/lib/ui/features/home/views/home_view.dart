import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../view_models/sites_viewmodel.dart';
import '../../browser/views/browser_view.dart';
import '../../../core/tokens.dart';

class HomeView extends StatefulWidget {
  const HomeView({super.key});
  @override
  State<HomeView> createState() => _HomeViewState();
}

class _HomeViewState extends State<HomeView> {
  final _ctrl = TextEditingController();

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Cine Gbro')),
      body: Padding(
        padding: AppSpacing.pageH16,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AppSpacing.v16,
            const _CountLabel(),
            AppSpacing.v8,
            // Alta rápida: acepta dominio o link completo pegado.
            TextField(
              controller: _ctrl,
              decoration: InputDecoration(
                hintText: 'Pegá link o dominio: pelispedia.mov',
                border: const OutlineInputBorder(),
                suffixIcon: IconButton(
                  icon: const Icon(Icons.paste),
                  tooltip: 'Pegar',
                  onPressed: _paste,
                ),
              ),
              keyboardType: TextInputType.url,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _add(),
            ),
            AppSpacing.v8,
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: _add,
                icon: const Icon(Icons.block),
                label: const Text('Bloquear este sitio'),
              ),
            ),
            AppSpacing.v8,
            const Expanded(child: _SiteList()),
            AppSpacing.v16,
          ],
        ),
      ),
    );
  }

  Future<void> _paste() async {
    final data = await Clipboard.getData('text/plain');
    final text = data?.text?.trim() ?? '';
    if (text.isEmpty) return;
    _ctrl.text = text;
    _add();
  }

  void _add() {
    final text = _ctrl.text;
    if (text.trim().isEmpty) return;
    context.read<SitesViewModel>().add(text);
    _ctrl.clear();
    FocusScope.of(context).unfocus();
  }
}

/// Solo se reconstruye cuando cambia el contador (no la lista).
class _CountLabel extends StatelessWidget {
  const _CountLabel();

  @override
  Widget build(BuildContext context) {
    final count = context.select<SitesViewModel, int>((vm) => vm.blockedCount);
    return Text('Popups bloqueados: $count',
        style: Theme.of(context).textTheme.bodySmall);
  }
}

/// Solo se reconstruye cuando cambia la lista de sitios.
class _SiteList extends StatelessWidget {
  const _SiteList();

  @override
  Widget build(BuildContext context) {
    final loading = context.select<SitesViewModel, bool>((vm) => vm.loading);
    final sites = context.select<SitesViewModel, List<String>>((vm) => vm.sites);
    if (loading) return const Center(child: CircularProgressIndicator());
    if (sites.isEmpty) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 24),
        child:
            Center(child: Text('Todavía no hay sitios.\nPegá arriba el primero.')),
      );
    }
    return ListView.builder(
      itemCount: sites.length,
      itemBuilder: (context, i) {
        final site = sites[i];
        return Container(
          margin: const EdgeInsets.only(bottom: 8),
          decoration: BoxDecoration(
            color: Theme.of(context).colorScheme.surfaceContainerHighest,
            borderRadius: BorderRadius.circular(16),
          ),
          child: ListTile(
            title: Text(site),
            trailing: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                IconButton(
                  icon: const Icon(Icons.delete_outline),
                  onPressed: () => context.read<SitesViewModel>().remove(site),
                ),
                const Icon(Icons.chevron_right),
              ],
            ),
            onTap: () {
              final vm = context.read<SitesViewModel>();
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => BrowserView(site: site)),
              ).then((_) => vm.refreshCount());
            },
          ),
        );
      },
    );
  }
}
