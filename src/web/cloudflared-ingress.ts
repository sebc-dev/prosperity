import type { PublicRoute } from './public-routes.ts';

export function renderCloudflaredIngress(
  routes: readonly PublicRoute[],
  options: { readonly service: string; readonly credentialsFile?: string },
): string {
  return `${String(routes.length)}${options.service}`;
}
