import { createServer } from 'node:http';

const pageRoute = /^\/p\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(\/submit)?$/u;
const workPackageRoute = /^\/w\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(form|records(?:\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?)$/u;
const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function browserResource({ url = '', method }) {
  const page = pageRoute.exec(url);
  if (page && method === (page[2] ? 'POST' : 'GET')) {
    return { pageId: page[1], access: page[2] ? 'submit' : 'read' };
  }
  const workPackage = workPackageRoute.exec(url);
  if (workPackage && (method === 'GET' || (method === 'POST' && workPackage[2] === 'form'))) {
    const [view, recordId] = workPackage[2].split('/');
    return { packageId: workPackage[1], view, recordId, access: method === 'POST' ? 'submit' : 'read' };
  }
}

export function createMobilePageServer({ origin, pageService, authenticate }) {
  const publicUrl = new URL(origin);
  if (publicUrl.protocol !== 'https:' || publicUrl.origin !== origin || typeof authenticate !== 'function') {
    throw new Error('invalid_mobile_page_config');
  }
  const browser = pageService.createAuthenticatedBrowserHandler({
    origin,
    authenticate: req => authenticate(req, browserResource(req))
  });

  return createServer({ requestTimeout: 15_000 }, (req, res) => {
    if (req.headers.host !== publicUrl.host || !browserResource(req)) {
      res.writeHead(404, privateHeaders).end();
      return;
    }
    return browser(req, res);
  });
}
