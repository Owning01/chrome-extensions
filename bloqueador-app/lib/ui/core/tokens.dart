import 'package:flutter/material.dart';

abstract class AppSpacing {
  static const v8 = SizedBox(height: 8);
  static const v16 = SizedBox(height: 16);
  static const v24 = SizedBox(height: 24);
  static const h8 = SizedBox(width: 8);
  static const pageH16 = EdgeInsets.symmetric(horizontal: 16);
  static const p16 = EdgeInsets.all(16);
}

abstract class AppBreakpoints {
  static const double mobileMax = 600;
}
