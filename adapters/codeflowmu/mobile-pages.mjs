import { createServer } from 'node:http';

const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const pageRoute = new RegExp(`^/p/(${uuid})(?:/(submit|next|export[.]csv|attachments/${uuid}))?$`, 'u');
const workPackageRoute = new RegExp(`^/w/(${uuid})/(form|records[.]csv|records(?:/${uuid}(?:/edit|/attachments/${uuid})?)?)$`, 'u');
const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function browserResource({ url = '', method }) {
  const page = pageRoute.exec(url);
  if (page && method === (page[2] === 'submit' ? 'POST' : 'GET')) {
    return { pageId: page[1], access: page[2] === 'submit' ? 'submit' : 'read' };
  }
  const workPackage = workPackageRoute.exec(url);
  if (!workPackage) return;
  const [view, recordId, action] = workPackage[2].split('/');
  const submitting = method === 'POST' && (view === 'form' || action === 'edit');
  if (method === 'GET' || submitting) {
    return { packageId: workPackage[1], view, recordId, access: submitting ? 'submit' : 'read' };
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
