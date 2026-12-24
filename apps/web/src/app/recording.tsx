import { type InstanceResponse, type RecordingResponse, recordingResponse } from '@rxf/contracts';
import { useMutation } from '@tanstack/react-query';
import { sendJson } from '../api.ts';
import { t } from '../i18n.ts';
import { errorText } from '../ui/errors.ts';
import { FormError } from '../ui/Field.tsx';
import { useElevated } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';

/** Hands the recording to the browser as a file; it exists nowhere else. */
function download(recording: RecordingResponse): string {
  const day = new Date(recording.recordedAt).toISOString().slice(0, 10);
  const file = `${day}-${recording.plugin.id}-recording.json`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(recording, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file;
  link.click();
  // Later, because some browsers read the blob only after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return file;
}

/** Records the device's answers, anonymized by the server, as test data for the plugin (admins only). */
export function RecordingCard({ instance }: { instance: InstanceResponse }) {
  const elevated = useElevated();
  const record = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const recording = await elevated(() =>
        sendJson('POST', `/api/instances/${instance.id}/recording`, recordingResponse),
      );
      if (!recording) return null;
      const failed = recording.collectors.filter((collector) => !collector.ok);
      return {
        file: download(recording),
        count: recording.exchanges.filter((exchange) => exchange.error === undefined).length,
        failed: failed.map((collector) => `${collector.id} (${collector.code ?? '?'})`).join(', '),
      };
    },
  });
  return (
    <section className={`${ui.card} ${ui.form}`} aria-labelledby="recording-title">
      <h2 id="recording-title" className={ui.cardTitle}>
        {t('recording.title')}
      </h2>
      <p className={ui.muted}>{t('recording.intro')}</p>
      <FormError message={record.isError ? errorText(record.error) : null} />
      <p role="status" hidden={!record.data} className={`${ui.callout} ${ui.ok}`}>
        {record.data ? t('recording.done', { file: record.data.file, count: record.data.count }) : null}
      </p>
      {record.data?.failed ? <p>{t('recording.partial', { failed: record.data.failed })}</p> : null}
      <div className={ui.actions}>
        <button
          type="button"
          className={`${ui.btn} ${ui.outline}`}
          disabled={record.isPending}
          onClick={() => record.mutate()}
        >
          {t(record.isPending ? 'recording.running' : 'recording.start')}
        </button>
      </div>
    </section>
  );
}
