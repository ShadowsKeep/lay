import { NextResponse, type NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === '/old-login') return NextResponse.redirect(new URL('/', request.url));
  if (request.nextUrl.pathname === '/dashboard') request.headers.set('x-area', 'dashboard');
  return NextResponse.next();
}
