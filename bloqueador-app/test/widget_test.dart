import 'package:flutter_test/flutter_test.dart';
import 'package:bloqueador_app/main.dart';

void main() {
  testWidgets('App arranca', (WidgetTester tester) async {
    await tester.pumpWidget(const BloqueadorApp());
    expect(find.text('Cine Gbro'), findsOneWidget);
  });
}
