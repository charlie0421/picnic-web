export function mapVoteEdgeError(
  status: number | undefined,
  body: unknown,
): { status: number; error: string; code?: 'REQUIRED_AGREEMENT' } {
  const normalizedStatus = typeof status === 'number' && status >= 400 ? status : 500;
  if (body && typeof body === 'object') {
    const reply = body as { error?: unknown; message?: unknown; code?: unknown };
    const detail = reply.error && typeof reply.error === 'object'
      ? reply.error as { code?: unknown; message?: unknown }
      : reply;
    if (normalizedStatus === 403 && detail.code === 'REQUIRED_AGREEMENT') {
      return {
        status: 403,
        code: 'REQUIRED_AGREEMENT',
        error: typeof detail.message === 'string' && detail.message.trim()
          ? detail.message
          : 'Please accept the required terms and privacy policy to vote.',
      };
    }
    const message = reply.error ?? reply.message;
    if (typeof message === 'string' && message.length > 0) {
      return { status: normalizedStatus, error: message };
    }
  }
  return { status: normalizedStatus, error: 'VOTE_SUBMIT_FAILED' };
}
