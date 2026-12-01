import { classifyFirstSegment } from '../i18n/locale-routing';

/** middleware(Edge)가 쓴다. next.config.js 의 같은 조건처럼 포트와 대소문자를 가리지 않는다. */
export const isChartHost = (host: string | null): boolean => host?.split(':', 1)[0].toLowerCase() === 'chart.picnic.fan';

/**
 * chart.picnic.fan 의 경로에 해당하는 www 의 경로. 첫 화면과 언어 주소는 차트, 나머지는 같은 경로다.
 * 언어가 없는 주소의 언어는 www 가 붙인다.
 */
export function chartHostPath(pathname: string): string {
  if (pathname === '/') return '/charts';
  const root = /^\/([^/]+)\/?$/.exec(pathname);
  const segment = root && classifyFirstSegment(root[1]);
  return segment && (segment.kind === 'canonical' || segment.kind === 'variant') ? `/${segment.lang}/charts` : pathname;
}
