// Accessible modal dialogs for PIN entry and sign-out notices (pure React DOM, zero react-native).
import { useState, type ReactNode } from 'react';
import { Actions, Button, Card, Input, T, useTheme } from './kit';
import { screenMax, sp } from './theme';

function Sheet({ visible, onClose, children }: { visible: boolean; onClose(): void; children: ReactNode }) {
  const { c } = useTheme();
  if (!visible) return null;
  return (
    <div role="dialog" aria-modal="true" onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: `${sp[5]}px`, backgroundColor: c.surfaceInset + 'E6' }}>
      <div style={{ width: '100%', maxWidth: screenMax - 2 * sp[5] }}>{children}</div>
    </div>
  );
}

export function PinDialog({ ask, pinLength, onAnswer }: { ask: boolean; pinLength: number; onAnswer(v: string | null): void }) {
  const [pin, setPin] = useState('');
  const answer = (v: string | null) => { setPin(''); onAnswer(v); };
  return (
    <Sheet visible={ask} onClose={() => answer(null)}>
      <Card boxed title="Enter your PIN" subtitle="The PIN is checked on this phone.">
        <Input label="PIN" secureTextEntry keyboardType="number-pad" maxLength={pinLength} value={pin} onChangeText={setPin} />
        <Actions>
          <Button label="Confirm" icon="lock" disabled={pin.length === 0} onPress={() => answer(pin)} />
          <Button label="Cancel" variant="secondary" onPress={() => answer(null)} />
        </Actions>
      </Card>
    </Sheet>
  );
}

export function NoticeDialog({ text, onClose }: { text: string | null; onClose(): void }) {
  return (
    <Sheet visible={text !== null} onClose={onClose}>
      <Card boxed title="Not done">
        <T role="table">{text ?? ''}</T>
        <Actions><Button label="OK" variant="secondary" onPress={onClose} /></Actions>
      </Card>
    </Sheet>
  );
}
