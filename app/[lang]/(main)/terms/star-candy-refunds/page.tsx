import { notFound } from 'next/navigation';
import { WebCardRefundTerms } from '@/components/common/WebCardRefundTerms';

export const dynamic = 'force-dynamic';

export default async function StarCandyRefundTermsPage({ params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  if (lang !== 'ko' && lang !== 'en') notFound();

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
      <WebCardRefundTerms language={lang} heading="h1" />
    </main>
  );
}
