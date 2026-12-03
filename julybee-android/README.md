# JulyBee Android WebView

Ứng dụng Android native đóng gói [https://julybee.net/](https://julybee.net/).
Project dùng WebView, không cần Gradle hay Android Studio để build trong sandbox.

## Tính năng

- WebView toàn màn hình, bật JavaScript, DOM storage và cookie.
- Mở các scheme như `mailto:`, `tel:`, `intent:` bằng ứng dụng phù hợp.
- Hỗ trợ upload tệp (`<input type="file">`) và tải tệp qua Download Manager.
- Hỗ trợ video HTML5 toàn màn hình, popup và chuyển hướng đăng nhập.
- Nút Back quay lại lịch sử web; có thanh tiến trình và màn hình mất mạng/thử lại.
- Không thêm JavaScript bridge, không cho phép HTTP cleartext, không có analytics.

APK sau build nằm tại **`release/JulyBee.apk`**.

## Build lại

Từ thư mục gốc của repository:

```bash
# Tải toolchain một lần:
./julybee-android/bootstrap-tools.sh

# Build, căn chỉnh và ký APK:
./julybee-android/build.sh
```

Script tạo khóa ký release local tại `.tools/signing/julybee-release.p12` (đã
được Git ignore). **Hãy giữ tệp này và mật khẩu** nếu muốn các bản build sau
được Android nhận là bản cập nhật của cùng một app. Có thể đổi khóa bằng các
biến môi trường `JULYBEE_KEYSTORE`, `JULYBEE_KEY_ALIAS` và
`JULYBEE_KEY_PASSWORD`.

Toolchain đang dùng:

- aapt2 2.20 (`aaptjs3@2.0.2`)
- Android platform jar, ECJ 3.45, D8/R8 8.2.2, apksigner 0.9
- JDK/JRE 17 portable (`javajre-linux-64@17.0.8`)

## Cài lên điện thoại

1. Chép `release/JulyBee.apk` vào điện thoại.
2. Mở tệp bằng trình quản lý tệp.
3. Nếu được hỏi, cho phép trình quản lý tệp **cài đặt ứng dụng không rõ nguồn gốc**.
4. Cài đặt và mở **JulyBee**.

Yêu cầu Android 8.0 (API 26) trở lên.
