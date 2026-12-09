import { ReactNode, Suspense } from 'react';
import PublicSpeedInsights from '@/components/client/analytics/PublicSpeedInsights';
import MainLayoutClient from '@/components/layouts/MainLayoutClient';

interface MainLayoutProps {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}

export default async function MainLayout({ children, params }: MainLayoutProps) {
  const { lang } = await params;

  return (
    <MainLayoutClient initialLanguage={lang}>
      {children}
      {process.env.VERCEL_ENV === 'production' && (
        <Suspense fallback={null}>
          <PublicSpeedInsights />
        </Suspense>
      )}
    </MainLayoutClient>
  );
}
