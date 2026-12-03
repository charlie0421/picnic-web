import LoginScreen from '@/components/client/auth/login/LoginScreen';
import { reviewLoginEmail } from '@/lib/payment/portone-hosted/reviewer';

export default function LoginPage() {
  return <LoginScreen showReviewLogin={Boolean(reviewLoginEmail())} />;
}
