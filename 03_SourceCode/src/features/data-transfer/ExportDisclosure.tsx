import { useEffect } from 'react';
import { useStore } from 'zustand';
import {
  EXPORT_DISCLOSURE,
  EXPORT_RANGES,
  type ExportDisclosureService,
} from '../../application/data-transfer/export-disclosure';
import { ShareDialog } from '../share/ShareDialog';
export function ExportDisclosure({ service }: Readonly<{ service: ExportDisclosureService }>) {
  const pending = useStore(service.state, (s) => s.pending);
  useEffect(() => () => service.cancel(), [service]);
  if (pending === null) return null;
  return (
    <ShareDialog title="JSON 导出与保管确认" onClose={service.cancel}>
      <p>{EXPORT_RANGES[pending]}</p>
      <p>{EXPORT_DISCLOSURE}</p>
      <button onClick={service.confirm}>了解内容，确认下载</button>
    </ShareDialog>
  );
}
