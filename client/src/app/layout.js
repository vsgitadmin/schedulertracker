import { AuthProvider } from "../lib/AuthContext";
import { QueryProvider } from "../lib/QueryProvider";
import { ToastProvider } from "../lib/ToastContext";
import SourceGuard from "../components/SourceGuard";
import "./globals.css";

export const metadata = {
  title: "Project One",
  description: "Engineering submission schedule tracker",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link
          href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css"
          rel="stylesheet"
        />
        <link
          href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.css"
          rel="stylesheet"
        />
        {/* Montserrat — the login page font. */}
        <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&display=swap" rel="stylesheet" />
      </head>
      <body>
        <SourceGuard />
        <QueryProvider>
          <ToastProvider>
            <AuthProvider>{children}</AuthProvider>
          </ToastProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
