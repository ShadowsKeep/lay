import { defineMiddleware } from 'astro:middleware';

export const onRequest = defineMiddleware((context, next) => {
  if (!context.cookies.has('s')) return context.redirect('/login-page');
  return next();
});
