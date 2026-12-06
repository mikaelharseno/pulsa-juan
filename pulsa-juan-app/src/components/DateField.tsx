import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import React, { useState } from 'react';
import { Platform, Pressable, ViewStyle } from 'react-native';

import { colors } from '../theme';
import { Field } from './ui';

/** Date as YYYY-MM-DD in local time, the format the API filters take. */
export function isoDate(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Date input that opens the phone's calendar: tapping the field or its calendar button picks a day
 * (no typing on Android / iOS); on web the YYYY-MM-DD text stays typeable.
 */
export function DateField({ label, value, onChange, style, testID }: { label: string; value: string; onChange: (v: string) => void; style?: ViewStyle; testID?: string }) {
  const [open, setOpen] = useState(false);
  const native = Platform.OS !== 'web';
  return (
    <>
      <Pressable onPress={() => native && setOpen(true)} style={style} disabled={!native} testID={testID}>
        <Field
          label={label}
          value={value}
          onChangeText={onChange}
          placeholder="YYYY-MM-DD"
          editable={!native}
          pointerEvents={native ? 'none' : 'auto'}
          right={native ? <Ionicons name="calendar-outline" size={20} color={colors.tealDark} /> : undefined}
        />
      </Pressable>
      {open ? (
        <DateTimePicker
          value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00') : new Date()}
          mode="date"
          maximumDate={new Date()}
          onChange={(e, date) => {
            setOpen(false);
            if (e.type === 'set' && date) onChange(isoDate(date));
          }}
        />
      ) : null}
    </>
  );
}
