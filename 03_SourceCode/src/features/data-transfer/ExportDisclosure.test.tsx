import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createExportDisclosure,
  EXPORT_RANGES,
} from '../../application/data-transfer/export-disclosure';
import { ExportDisclosure } from './ExportDisclosure';
const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
beforeEach(() => {
  // jsdom has no modal implementation; native interaction is covered by both browser projects.
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});
it.each(['full', 'selected', 'single'] as const)(
  '%s disclosure states exact range and does not download on cancel',
  (kind) => {
    const write = vi.fn().mockResolvedValue(undefined);
    const service = createExportDisclosure({ write }, { digest: () => Promise.resolve('unused') });
    service.state.setState({ pending: kind });
    const cancel = vi.spyOn(service, 'cancel');
    render(<ExportDisclosure service={service} />);
    const dialog = screen.getByRole('dialog', { name: 'JSON 导出与保管确认' });
    expect(dialog).toHaveTextContent(EXPORT_RANGES[kind]);
    for (const text of [
      '普通 JSON',
      '未加密',
      '不验证来源身份',
      '不是密码保护',
      '分享或上传前',
      '安全存储位置',
    ])
      expect(dialog).toHaveTextContent(text);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
  },
);
