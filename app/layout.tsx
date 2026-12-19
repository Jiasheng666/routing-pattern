import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "路由模式演示 · Agentic Design Patterns 第2章",
  description: "交互演示 LangChain 与 Google ADK 两种 Routing 架构，展示分类、转交、工具调用与完整轨迹。",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;500;700&family=Noto+Serif+SC:wght@600;700&family=Source+Serif+4:wght@600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
