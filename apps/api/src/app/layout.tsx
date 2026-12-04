import type { ReactNode } from "react";

export const metadata = {
  title: "Queue Manager API",
  description: "Queue Manager (QM) backend API service",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
