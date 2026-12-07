'use server';

import { createSupabaseServerClient, isWithdrawnUser } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { isFileEntry, validateAttachments } from '@/lib/qna/attachment-policy';
import { requireAgreementForUser } from '@/lib/required-agreement/server';

// code 는 필수 약관 동의 판정이 실패했을 때만 있다(REQUIRED_AGREEMENT 등, PICNIC-3353).
type QnaThreadActionState = { error: string | null; code?: string };

export async function createQnaThreadAction(
  _: QnaThreadActionState,
  formData: FormData,
): Promise<QnaThreadActionState> {
  let title = formData.get('title') as string;
  const content = formData.get('content') as string;
  const lang = (formData.get('lang') as string) || 'en';
  const categoryCode = (formData.get('category_code') as string) || null;
  const files = formData
    .getAll('attachments')
    .filter((f): f is File => isFileEntry(f) && f.size > 0);

  // Initialize supabase client early (needed to fetch category label)
  const supabase = await createSupabaseServerClient();

  // Enforce title for CONCERT2025* categories as the category label (localized)
  if (categoryCode && categoryCode.startsWith('CONCERT2025')) {
    try {
      const { data: cat } = await supabase
        .from('qna_categories')
        .select('label')
        .eq('code', categoryCode)
        .single();
      const labelObj: any = cat?.label || {};
      const labelText = labelObj?.[lang] || labelObj?.['en'] || labelObj?.['ko'] || categoryCode || 'CONCERT2025';
      title = typeof labelText === 'string' ? labelText : String(labelText);
    } catch (e) {
      // Fallback if fetch fails
      title = 'CONCERT2025';
    }
  }

  if (!title.trim() || !content.trim()) {
    return { error: 'Title and content are required.' };
  }

  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return { error: 'User not authenticated.' };
  }

  // 탈퇴 회원 체크
  const isWithdrawn = await isWithdrawnUser(user.id, { failClosed: true });
  if (isWithdrawn) {
    return { error: 'A member who has unsubscribed.' };
  }

  // 필수 약관 동의 전에는 문의를 만들지 않는다(PICNIC-3353, D8). 서버 액션은 리디렉션하지 않고
  // 기존 실패 형식에 code 를 실어 돌려준다. 화면 문구는 브라우저가 code 로 고른다.
  const agreementDenied = await requireAgreementForUser(supabase, user.id);
  if (agreementDenied) {
    const { error, code } = (await agreementDenied.json()) as { error: string; code: string };
    return { error, code };
  }

  // 스레드를 만들기 전에 첨부를 검증한다 (/api/qna/messages 와 같은 정책)
  const validation = await validateAttachments(files);
  if (!validation.ok) {
    return { error: validation.error };
  }

  const { data: threadData, error: threadError } = await supabase
    .from('qna_threads')
    .insert({ title, user_id: user.id, category_code: categoryCode })
    .select()
    .single();

  if (threadError || !threadData) {
    console.error('Error creating Q&A thread:', threadError);
    return { error: 'Failed to create a new Q&A thread.' };
  }

  const { data: messageData, error: messageError } = await supabase
    .from('qna_messages')
    .insert({
      thread_id: threadData.id,
      user_id: user.id,
      content: content,
    })
    .select()
    .single();

  if (messageError) {
    console.error('Error creating initial message:', messageError);
    // Optional: Clean up the created thread if the message fails
    await supabase.from('qna_threads').delete().match({ id: threadData.id });
    return { error: 'Failed to create the initial message.' };
  }

  // Handle attachments for the initial message
  if (validation.files.length > 0 && messageData) {
    for (const { file, contentType, ext } of validation.files) {
      try {
        const uuid = (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
        const originalName = file.name || '';
        const safeFileName = `${uuid}${ext}`;
        const filePath = `${user.id}/${threadData.id}/${safeFileName}`;

        const { error: uploadError } = await supabase.storage
          .from('qna_attachments')
          .upload(filePath, file, {
            contentType,
            upsert: false,
          });

        if (uploadError) {
          console.error('Error uploading initial attachment:', uploadError);
          return { error: 'Failed to upload attachment.' };
        }

        const { error: attachmentError } = await supabase
          .from('qna_attachments')
          .insert({
            message_id: messageData.id,
            file_name: originalName || safeFileName,
            file_path: filePath,
            file_type: contentType,
            file_size: file.size,
          });

        if (attachmentError) {
          console.error('Error saving initial attachment metadata:', attachmentError);
          return { error: 'Failed to save attachment metadata.' };
        }
      } catch (e) {
        console.error('Unexpected error while handling initial attachments:', e);
        return { error: 'Failed to process attachments.' };
      }
    }
  }

  // Notify watchers/moderators (optional) about new question (basic: no watchers)
  try {
    await supabase.functions.invoke('notify-qna-event', {
      body: {
        type: 'question_created',
        question_id: threadData.id,
        question_author_id: user.id,
        watchers: [],
      }
    });
  } catch (_) {}

  revalidatePath(`/${lang}/mypage/qna`);
  revalidatePath(`/${lang}/mypage/qna/${threadData.id}`);
  redirect(`/${lang}/mypage/qna/${threadData.id}`);
}
