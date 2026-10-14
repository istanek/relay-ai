import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Fixer",
  description: "Your portable computer assistant.",
};

export default function PortableLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
