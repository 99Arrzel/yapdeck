import { useRef, type ReactNode } from 'react';
import { Drawer } from '@base-ui/react/drawer';
import { Switch } from '@base-ui/react/switch';

type SheetProps = { title: string; dismiss: () => void; busy?: boolean; children: ReactNode };

export function Sheet({ title, dismiss, busy, children }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  return <Drawer.Root defaultOpen swipeDirection="down" disablePointerDismissal={busy}
    onOpenChange={(open, event) => { if (!open && busy) event.cancel(); }}
    onOpenChangeComplete={open => { if (!open) dismiss(); }}>
    <Drawer.Portal>
      <Drawer.Backdrop className="sheet-shade" />
      <Drawer.Viewport className="sheet-viewport">
        <Drawer.Popup className="sheet" aria-label={title} ref={panel} initialFocus={panel}>
          <div className="sheet-grip" aria-hidden="true" />
          <Drawer.Content className="sheet-content">{children}</Drawer.Content>
        </Drawer.Popup>
      </Drawer.Viewport>
    </Drawer.Portal>
  </Drawer.Root>;
}

export function Toggle({ label, checked, disabled, change }: {
  label: string; checked: boolean; disabled?: boolean; change: (checked: boolean) => void;
}) {
  return <Switch.Root className="toggle" aria-label={label} checked={checked} disabled={disabled} onCheckedChange={change}>
    <Switch.Thumb className="toggle-thumb" />
  </Switch.Root>;
}
