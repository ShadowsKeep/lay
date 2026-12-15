export async function sendReceipt(id: string) {
  await fetch('https://mail.example.com/send', { method: 'POST', body: id });
}
