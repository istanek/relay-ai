import type { Metadata } from "next";
import "highlight.js/styles/github.css";
import "./globals.css";
import "./spark.css";
import "./interface.css";
import "./localModels.css";
import "./tasks.css";
import "./bots.css";
import "./kioskPolish.css";
import "./fileChanges.css";
import "./focusedChat.css";
import "./screenShare.css";
import "./relay.css";
import "./settingsDesign.css";
import "./workDesign.css";
import { uiPreferences } from "@/lib/storage/uiPreferences";
import UiPreferencesProvider from "./UiPreferences";
import DesktopTitleBar from "./DesktopTitleBar";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Relay AI",
  description: "Your personal agent workspace for chat, research, code and files.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const preferences = uiPreferences();
  return (
    <html lang="en" data-theme={preferences.theme}>
      <body><UiPreferencesProvider initial={preferences}><DesktopTitleBar>{children}</DesktopTitleBar></UiPreferencesProvider></body>
    </html>
  );
}
