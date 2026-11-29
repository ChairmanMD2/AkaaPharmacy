import { useEffect, useState } from 'react';
import { supabase, errMsg } from '../lib/supabase';
import { Button, ErrorBox, Modal, Spinner } from './ui';

/** Shows a stored picture or PDF (such as a prescription) inside the app, without sending the user to another website. */
export function FileViewer({ bucket, path, title, onClose }: { bucket: string; path: string; title: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [kind, setKind] = useState<'image' | 'pdf' | 'other'>('image');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true, made: string | null = null;
    (async () => {
      const { data, error } = await supabase.storage.from(bucket).download(path);
      if (!alive) return;
      if (error || !data) return setErr(errMsg(error ?? 'The file could not be opened.'));
      made = URL.createObjectURL(data);
      setKind(data.type === 'application/pdf' ? 'pdf' : data.type.startsWith('image/') ? 'image' : 'other');
      setUrl(made);
    })();
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [bucket, path]);

  return (
    <Modal title={title} wide onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      {err ? <ErrorBox message={err} /> : !url ? <Spinner label="Opening…" /> : kind === 'pdf' ? (
        <iframe title={title} src={url} className="h-[70vh] w-full rounded-lg border border-line" />
      ) : kind === 'image' ? (
        <img src={url} alt={title} className="mx-auto max-h-[70vh] rounded-lg border border-line bg-white object-contain" />
      ) : <p className="text-sm text-muted">This kind of file cannot be shown here.</p>}
    </Modal>
  );
}
