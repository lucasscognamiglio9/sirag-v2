import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "S.I.R.A.G. v2 — Estación Autónoma de Pesaje Bovino",
  description:
    "Gemelo digital 3D Walk-over Weighing, visión cenital YOLO11n sobre píxeles reales y filtro dinámico de 4 celdas de carga @ 20 Hz.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className={`${inter.variable} ${jetbrainsMono.variable} dark`}>
      <body className="min-h-screen bg-black font-sans text-[#ededed] antialiased selection:bg-white selection:text-black">
        {children}
      </body>
    </html>
  );
}
