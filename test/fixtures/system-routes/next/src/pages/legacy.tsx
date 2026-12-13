import Router from 'next/router';

export default function Legacy() {
  return <button onClick={() => Router.push('/about')}>About</button>;
}
