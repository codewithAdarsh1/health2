import React, { useState } from 'react';
import { Camera, CheckCircle2, Loader2, Upload } from 'lucide-react';

async function readCompressedImage(file: File): Promise<{ name: string; mimeType: string; data: string }> {
  const raw = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read photo'));
    reader.readAsDataURL(file);
  });
  if (!file.type.startsWith('image/') || file.size < 500_000) {
    return { name: file.name, mimeType: file.type || 'image/jpeg', data: raw };
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1500;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ name: file.name, mimeType: file.type || 'image/jpeg', data: raw });
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({
        name: file.name.replace(/\.[^.]+$/, '.jpg'),
        mimeType: 'image/jpeg',
        data: canvas.toDataURL('image/jpeg', 0.85),
      });
    };
    img.onerror = () => resolve({ name: file.name, mimeType: file.type || 'image/jpeg', data: raw });
    img.src = raw;
  });
}

export function PhoneUploadPage({ sessionId }: { sessionId: string }) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState('');

  async function handleSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (list.length === 0) return;

    setSending(true);
    setError(null);
    try {
      const files = await Promise.all(list.slice(0, 3).map((f) => readCompressedImage(f)));
      const res = await fetch(`/api/sync/session/${encodeURIComponent(sessionId)}/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files, notes }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not send photo.');
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed. Please try again.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#f5f5f7] px-5 py-12 text-center text-[#1d1d1f]">
      <div className="w-full max-w-md space-y-6 rounded-[28px] bg-white p-8">
        <div>
          <p className="text-[13px] font-semibold text-[#0066cc]">SwasthyaSathi Phone Link</p>
          <h1 className="mt-2 text-[28px] font-semibold leading-[1.1] tracking-[-0.015em] text-[#1d1d1f]">
            {sent ? 'Sent to your computer' : 'Take a photo'}
          </h1>
          <p className="mt-2 text-[15px] leading-[1.45] text-[#707070]">
            {sent
              ? 'Your document is now sorting automatically on the computer screen.'
              : 'Snap your prescription, lab report, or hospital bill. It will appear on the computer automatically.'}
          </p>
        </div>

        {sent ? (
          <div className="space-y-4">
            <CheckCircle2 className="mx-auto h-14 w-14 text-[#15803d]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => {
                setSent(false);
                setNotes('');
              }}
              className="w-full rounded-full border border-[#86868b] py-3 text-[15px] font-medium text-[#1d1d1f]"
            >
              Send another photo
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <label className="flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-full bg-[#0071e3] px-6 py-5 text-[17px] font-semibold text-white transition-colors hover:bg-[#0066cc]">
              {sending ? (
                <>
                  <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                  <span>Sending…</span>
                </>
              ) : (
                <>
                  <Camera className="h-6 w-6" aria-hidden="true" />
                  <span>Take photo & send</span>
                </>
              )}
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => void handleSelect(e)}
                disabled={sending}
                className="sr-only"
              />
            </label>

            <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[#86868b] bg-white px-5 py-3 text-[15px] font-medium text-[#1d1d1f]">
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Choose from gallery / PDF</span>
              <input
                type="file"
                accept="image/*,application/pdf"
                multiple
                onChange={(e) => void handleSelect(e)}
                disabled={sending}
                className="sr-only"
              />
            </label>

            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional short note (e.g. eye check bill)"
              className="w-full rounded-full border border-[#d6d6d6] px-4 py-2.5 text-[14px] focus:border-[#0071e3] focus:outline-none"
            />

            {error && <p className="text-[13px] font-medium text-[#b64400]">{error}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
