export async function callFormApi(port, secret, path, args) {
  const response = await fetch('http://127.0.0.1:' + port + path, {
    method: 'POST', redirect: 'error',
    signal: AbortSignal.timeout(path === '/v1/files/save' ? 30_000 : 10_000),
    headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    body: JSON.stringify(args)
  });
  return { data: await response.json(), isError: !response.ok };
}
