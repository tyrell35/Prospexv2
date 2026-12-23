import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isCronAuthorized } from '@/lib/cron-secret';

const PUBLIC_PAGES = ['/login'];

const WEBHOOK_PREFIXES = [
  '/api/webhook/',
  '/api/instagram-webhook',
  '/api/reply-detected',
  '/api/slack/hunt-command',
];

function isPublicPage(pathname: string): boolean {
  if (PUBLIC_PAGES.includes(pathname)) return true;
  // Shareable prospect-facing pages
  if (pathname.startsWith('/pitch/') && pathname !== '/pitch') return true;
  if (pathname.startsWith('/quote/')) return true;
  return false;
}

function hasAuthCallbackParams(request: NextRequest): boolean {
  const params = request.nextUrl.searchParams;
  return params.has('code') || params.has('token_hash') || params.has('type');
}

function isPublicAsset(pathname: string): boolean {
  return (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    pathname.includes('.')
  );
}

function isWebhookRoute(pathname: string): boolean {
  return WEBHOOK_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

function isPublicPitchOrQuoteGet(request: NextRequest): boolean {
  if (request.method !== 'GET') return false;
  const { pathname, searchParams } = request.nextUrl;
  if (pathname === '/api/pitch' && searchParams.get('pitchId')) return true;
  if (pathname === '/api/quote' && searchParams.get('quoteId')) return true;
  return false;
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  const pathname = request.nextUrl.pathname;

  if (isPublicAsset(pathname)) return response;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

  let userId: string | null = null;
  if (url && anon) {
    const supabase = createServerClient(url, anon, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(name, value, options);
          });
        },
      },
    });
    const { data } = await supabase.auth.getUser();
    userId = data.user?.id ?? null;
  }

  if (isPublicPage(pathname) || isPublicPitchOrQuoteGet(request) || isWebhookRoute(pathname)) {
    return response;
  }

  // dm-campaigns POST mixes browser actions with an external webhook_reply.
  // The route itself authenticates non-webhook actions.
  if (pathname === '/api/dm-campaigns' && request.method === 'POST') {
    return response;
  }

  if (pathname.startsWith('/api/')) {
    if (userId || isCronAuthorized(request)) return response;
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!userId) {
    // PKCE recovery/invite links land with ?code=. Let the browser client
    // exchange that code instead of stripping it in a login redirect.
    if (hasAuthCallbackParams(request)) {
      return response;
    }
    const redirectUrl = new URL('/login', request.url);
    redirectUrl.searchParams.set('redirectTo', pathname);
    request.nextUrl.searchParams.forEach((value, key) => {
      if (key !== 'redirectTo') redirectUrl.searchParams.set(key, value);
    });
    return NextResponse.redirect(redirectUrl);
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
