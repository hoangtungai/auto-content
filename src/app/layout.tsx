import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Auto Content — edit & đăng video tự động",
  description: "Tự động edit video dài + shorts và đăng lên YouTube, TikTok, Facebook, Instagram.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
