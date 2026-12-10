import { useState, useCallback } from 'react';
import { Products } from '@/types/interfaces';
import { User } from '@supabase/supabase-js';
import { PaymentMethod } from './PaymentMethodSelector';
import { getCurrencyByPaymentMethod } from '@/utils/ip-detection';
import { payPalService } from '@/lib/payment/paypal';
import { resolvePaymentMethod } from '@/lib/payment/availability';
import { RequiredAgreementRedirect } from '@/lib/required-agreement/handle-required-agreement';
import { AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import {
  PAYPAL_POPUP_WIDTH,
  PAYPAL_POPUP_HEIGHT,
  PAYMENT_POLL_INTERVAL_MS,
  PAYMENT_POLL_TIMEOUT_MS,
  buildLoginRedirect,
  ShowLoginRequired,
} from './star-candy-utils';

interface UsePaymentHandlersParams {
  user: User | null;
  selectedPaymentMethod: PaymentMethod;
  processingProductId: string | null;
  setPendingPaymentId: (id: string | null) => void;
  setStoredPaymentId: (id: string) => void;
  router: AppRouterInstance;
  pathname: string | null;
  currentLanguage: string;
  showLoginRequired: ShowLoginRequired;
  t: (key: string) => string;
  ensureActiveMembership: () => Promise<boolean>;
  payPalLiveAllowed?: boolean;
}

export function usePaymentHandlers({
  user,
  processingProductId,
  router,
  pathname,
  currentLanguage,
  showLoginRequired,
  t,
  ensureActiveMembership,
  payPalLiveAllowed = false,
  selectedPaymentMethod: requestedPaymentMethod,
}: UsePaymentHandlersParams) {
  const selectedPaymentMethod = resolvePaymentMethod(requestedPaymentMethod);
  const [internalProcessingProductId, setProcessingProductId] = useState<string | null>(null);

  const effectiveProcessingProductId = processingProductId ?? internalProcessingProductId;

  const [portOneSelection, setPortOneSelection] = useState<{ actor: string; product: string } | null>(null);
  const portOneHostedProductId = user && portOneSelection?.actor === user.id ? portOneSelection.product : null;
  const closePortOneHostedCheckout = useCallback(() => setPortOneSelection(null), []);
  const [payPalLiveSelection, setPayPalLiveSelection] = useState<{ actor: string; product: string } | null>(null);
  const payPalLiveProductId = payPalLiveAllowed && selectedPaymentMethod === 'paypal' && user?.id === payPalLiveSelection?.actor
    ? payPalLiveSelection?.product ?? null : null;
  const closePayPalLiveCheckout = useCallback(() => setPayPalLiveSelection(null), []);

  const handlePayPalPayment = useCallback(async (product: Products) => {
    try {
      // Initialize PayPal service
      const initialized = await payPalService.initialize();
      if (!initialized) {
        throw new Error('PayPal SDK initialization failed');
      }

      // Create PayPal order
      const orderID = await payPalService.createOrder({
        productId: product.id,
        productName: product.product_name,
        amount: product.web_price_usd || 0,
        starCandy: product.star_candy || 0,
        bonusAmount: product.web_bonus_amount || 0,
        userId: user?.id || '',
        userEmail: user?.email || '',
      });

      // Get PayPal SDK instance and approve order
      const paypal = payPalService.getPayPal();
      if (paypal && paypal.Buttons) {
        // Open PayPal checkout in a popup
        const actions = {
          order: {
            get: () => Promise.resolve({ id: orderID }),
          },
        };

        // Redirect to PayPal approval URL
        const approvalUrl = `https://www.${process.env.NEXT_PUBLIC_PAYPAL_ENV === 'production' ? '' : 'sandbox.'}paypal.com/checkoutnow?token=${orderID}`;

        // Open PayPal in a centered popup window
        const width = PAYPAL_POPUP_WIDTH;
        const height = PAYPAL_POPUP_HEIGHT;
        const left = (window.screen.width / 2) - (width / 2);
        const top = (window.screen.height / 2) - (height / 2);

        const paypalWindow = window.open(
          approvalUrl,
          'paypal_checkout',
          `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`,
        );

        // Poll for payment completion
        const pollForCompletion = () => {
          const interval = setInterval(async () => {
            try {
              // Check if popup was closed
              if (paypalWindow?.closed) {
                clearInterval(interval);

                // Try to capture the order to check if payment was completed
                try {
                  const result = await payPalService.captureOrder(orderID);
                  if (result.success) {
                    alert(t('payment_success'));
                    window.location.reload();
                  }
                } catch {
                  // Payment likely was not completed
                }
                return;
              }

              // popup 이 paypal.com 으로 redirect 된 뒤 location.href 를 읽으면
              // SecurityError(cross-origin) 가 매 tick 마다 throw 되어 sentry 에
              // 노이즈가 쌓인다. 결제 완료 detect 는 위의 closed→captureOrder
              // 경로로 충분하므로 URL polling 은 제거.
            } catch (error) {
              console.error('Error polling payment status:', error);
            }
          }, PAYMENT_POLL_INTERVAL_MS);

          // Clear interval after timeout
          setTimeout(() => {
            clearInterval(interval);
            if (paypalWindow && !paypalWindow.closed) {
              paypalWindow.close();
            }
          }, PAYMENT_POLL_TIMEOUT_MS);
        };

        pollForCompletion();
      } else {
        // Fallback: redirect to PayPal
        const paypalPayUrl = `https://www.${process.env.NEXT_PUBLIC_PAYPAL_ENV === 'production' ? '' : 'sandbox.'}paypal.com/checkoutnow?token=${orderID}`;
        window.location.href = paypalPayUrl;
      }
    } catch (error) {
      // 필수 약관 동의 전(PICNIC-3353): 주문을 만들지 않았고 동의 화면으로 이동 중이다. 실패 알림을 띄우지 않는다.
      if (error instanceof RequiredAgreementRedirect) return;
      console.error('PayPal payment error:', error);
      alert(t('payment_failed'));
    }
  }, [user, t]);

  const handlePurchase = useCallback(async (product: Products) => {
    if (!user) {
      await buildLoginRedirect(pathname, currentLanguage, router, showLoginRequired);
      return;
    }

    if (effectiveProcessingProductId) {
      return; // 이미 처리 중인 결제가 있음
    }

    if (await ensureActiveMembership()) {
      return;
    }

    setProcessingProductId(product.id);

    try {
      if (selectedPaymentMethod === 'portone') {
        setPortOneSelection({ actor: user.id, product: product.id });
      } else if (payPalLiveAllowed && selectedPaymentMethod === 'paypal') {
        setPayPalLiveSelection({ actor: user.id, product: product.id });
      } else {
        await handlePayPalPayment(product);
      }
    } catch (error) {
      console.error('Payment error:', error);
      alert(t('payment_failed'));
    } finally {
      setProcessingProductId(null);
    }
  }, [user, effectiveProcessingProductId, selectedPaymentMethod, payPalLiveAllowed, handlePayPalPayment, pathname, currentLanguage, router, showLoginRequired, t, ensureActiveMembership]);

  const handlePaymentMethodChange = useCallback((method: PaymentMethod) => {
    // This is intentionally not exposed via state setter — the parent manages selectedPaymentMethod
    // The caller should update their own state
  }, []);

  const getCurrentPrice = useCallback((product: Products) => {
    const currency = getCurrencyByPaymentMethod(selectedPaymentMethod);
    return currency === 'KRW' ? product.web_price_krw : product.web_price_usd;
  }, [selectedPaymentMethod]);

  const getCurrentCurrency = useCallback(() => {
    return getCurrencyByPaymentMethod(selectedPaymentMethod);
  }, [selectedPaymentMethod]);

  return {
    handlePurchase,
    handlePaymentMethodChange,
    getCurrentPrice,
    getCurrentCurrency,
    processingProductId: internalProcessingProductId,
    portOneHostedProductId,
    closePortOneHostedCheckout,
    payPalLiveProductId,
    closePayPalLiveCheckout,
  };
}
