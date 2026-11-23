# hg_app

A new Flutter project.

## 构建 Android Release APK

在 `hg_app/` 目录下执行（固定注入生产后端地址，fir 分发口径）：

```bash
flutter build apk --release --dart-define=API_BASE_URL=https://www.avbaby.ai
```

产物：`build/app/outputs/flutter-apk/app-release.apk`。

## Getting Started

This project is a starting point for a Flutter application.

A few resources to get you started if this is your first Flutter project:

- [Lab: Write your first Flutter app](https://docs.flutter.dev/get-started/codelab)
- [Cookbook: Useful Flutter samples](https://docs.flutter.dev/cookbook)

For help getting started with Flutter development, view the
[online documentation](https://docs.flutter.dev/), which offers tutorials,
samples, guidance on mobile development, and a full API reference.
