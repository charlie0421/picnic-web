import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useLanguageStore } from '@/stores/languageStore';
import { useLocaleRouter } from '@/hooks/useLocaleRouter';

const Footer: React.FC = () => {
  const { currentLanguage } = useLanguageStore();
  const { getLocalizedPath } = useLocaleRouter();
  const [mounted, setMounted] = useState(false);

  // 컴포넌트가 마운트된 후에만 언어 변경을 적용
  useEffect(() => {
    setMounted(true);
  }, []);

  const content = {
    ko: {
      company:
        '상호명: 주식회사 아이콘캐스팅 | 사업자등록번호: 715-88-02791 | 대표자명: 임범',
      address:
        '사업장주소지: 경기도 고양시 덕양구 고양대로 1415, 씨1213-1호(창조혁신캠퍼스성사)',
      contact:
        '전화번호: 070-8058-9950 | 통신판매업번호: 제 2026-고양덕양구-2936 호',
      copyright: '© 2024 IconCasting Inc. All rights reserved.',
      privacyPolicy: '개인정보처리방침',
      termsOfService: '이용약관',
    },
    en: {
      company:
        'Company: IconCasting Inc. | Business Registration No: 715-88-02791 | CEO: Beom Lim',
      address:
        'Address: C1213-1, 1415 Goyang-daero, Deogyang-gu, Goyang-si, Gyeonggi-do, Korea',
      contact:
        'Phone: 070-8058-9950 | E-commerce Registration No: 2026-Goyang-Deogyang-gu-2936',
      copyright: '© 2024 IconCasting Inc. All rights reserved.',
      privacyPolicy: 'Privacy Policy',
      termsOfService: 'Terms of Service',
    },
  };

  // 서버사이드에서는 항상 영어로, 클라이언트에서 마운트된 후에 한국어로 변경
  const currentContent = mounted && currentLanguage === 'ko' ? content.ko : content.en;

  return (
    <footer className='w-full py-4 px-10 text-center text-gray-500 text-xs border-t border-gray-200'>
      <div className='space-y-2'>
        <div className='flex justify-center items-center gap-4 mb-3'>
          <Link
            href={getLocalizedPath('/privacy')}
            className='text-gray-600 hover:text-gray-800 underline transition-colors'
          >
            {currentContent.privacyPolicy}
          </Link>
          <span className='text-gray-400'>|</span>
          <Link
            href={getLocalizedPath('/terms')}
            className='text-gray-600 hover:text-gray-800 underline transition-colors'
          >
            {currentContent.termsOfService}
          </Link>
        </div>
        <p className='space-y-2'>
          <span className='block'>{currentContent.company}</span>
          <span className='block'>{currentContent.address}</span>
          <span className='block'>{currentContent.contact}</span>
          <span className='block mt-4'>{currentContent.copyright}</span>
        </p>
      </div>
    </footer>
  );
};

export default Footer;
