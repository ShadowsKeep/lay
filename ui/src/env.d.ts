// Ambient module declarations for Vite asset imports (vite/client types are not loaded: ui/tsconfig has types: []).
declare module '*.css';
declare module '*?url' {
  const url: string;
  export default url;
}

declare module '*?raw' {
  const text: string;
  export default text;
}
