import Link from 'next/link';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html>
      <body>
        <Link href="/">Home</Link>
        {children}
      </body>
    </html>
  );
}
