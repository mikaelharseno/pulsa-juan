import { Link, useLocalSearchParams } from 'expo-router';
import { isValidIndoMobile, isValidPin, normalizeIndonesianMobile } from 'pulsa-juan-common';
import React, { useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';

import { post } from '../../src/api/client';
import { Session } from '../../src/api/types';
import { AuthShell, AuthShellHandle, OrDivider } from '../../src/auth/AuthShell';
import { GOOGLE_CONFIGURED, GoogleButton } from '../../src/auth/GoogleButton';
import { useAuth } from '../../src/auth/useAuth';
import { DomicilePicker, domicileInput, EMPTY_DOMICILE } from '../../src/components/DomicilePicker';
import { normalizeReferralCode } from '../../src/components/ReferrerForm';
import { Button, CodeInput, Field } from '../../src/components/ui';
import { colors, font } from '../../src/theme';

/** Tuple of the Daftar fields in screen order, so the first wrong one can be scrolled to. */
const FIELDS = ['phone', 'name', 'domicile', 'password', 'pin', 'pin2'] as const;
type FieldKey = (typeof FIELDS)[number];

/**
 * Phone + profile + domicile + PIN in one form, no OTP (no SMS/WhatsApp cost;
 * the phone is stored unverified). Google sits on top; a Google sign-up arrives
 * with pendingGoogle set and fills the same form minus email. NIK is not asked
 * here: it comes from the KTP in the identity check ("Plus").
 * The Daftar button is never disabled: pressing it with a missing or wrong field shows every
 * error and scrolls to the first one (meeting 5 Dec 2026).
 */
export default function RegisterScreen() {
  const { ref, phone: phoneParam, notRegistered } = useLocalSearchParams<{ ref?: string; phone?: string; notRegistered?: string }>();
  const signIn = useAuth((s) => s.signIn);
  const pendingGoogle = useAuth((s) => s.pendingGoogle);
  const setPendingGoogle = useAuth((s) => s.setPendingGoogle);
  const setAskReferrer = useAuth((s) => s.setAskReferrer);
  const [domicile, setDomicile] = useState(EMPTY_DOMICILE);
  const [form, setForm] = useState({
    phone: phoneParam ?? '',
    name: pendingGoogle?.name ?? '',
    email: '',
    password: '',
    referralCode: normalizeReferralCode(ref ?? ''),
  });
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // false until the first press of Daftar: then every missing field shows its error, not just the typed ones
  const [triedSubmit, setTriedSubmit] = useState(false);
  const shell = useRef<AuthShellHandle>(null);
  const fieldY = useRef<Partial<Record<FieldKey, number>>>({});
  const phoneInput = useRef<TextInput>(null);
  const nameInput = useRef<TextInput>(null);
  const passwordInput = useRef<TextInput>(null);
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const at = (k: FieldKey) => ({ onLayout: (e: { nativeEvent: { layout: { y: number } } }) => { fieldY.current[k] = e.nativeEvent.layout.y; } });

  const phoneValid = isValidIndoMobile(normalizeIndonesianMobile(form.phone));
  const errors: Record<FieldKey, string | null> = {
    phone: !form.phone ? (triedSubmit ? 'Nomor HP wajib diisi' : null) : (form.phone.length >= 10 || triedSubmit) && !phoneValid ? 'Nomor HP tidak valid' : null,
    name: triedSubmit && form.name.trim().length < 2 ? 'Nama wajib diisi (minimal 2 huruf)' : null,
    domicile: triedSubmit && !domicile.district ? 'Pilih daerah domisili sampai kecamatan' : null,
    password: form.password && form.password.length < 6 ? 'Minimal 6 karakter' : null,
    pin: pin.length === 6 && !isValidPin(pin) ? 'PIN tidak boleh sama semua / berurutan' : triedSubmit && pin.length < 6 ? 'Buat PIN 6 angka' : null,
    pin2: pin2.length === 6 && pin2 !== pin ? 'PIN tidak sama' : triedSubmit && pin2.length < 6 ? 'Ulangi PIN 6 angka' : null,
  };

  // Daftar with a missing or wrong field: show every error, scroll to the first one and focus it when it is a text field
  const showFirstError = () => {
    const first = FIELDS.find((k) => {
      if (k === 'phone') return !phoneValid;
      if (k === 'name') return form.name.trim().length < 2;
      if (k === 'domicile') return !domicile.district;
      if (k === 'password') return !!form.password && form.password.length < 6;
      if (k === 'pin') return !isValidPin(pin);
      return pin2 !== pin;
    });
    if (!first) return false;
    setTriedSubmit(true);
    shell.current?.scrollToCardY(fieldY.current[first] ?? 0);
    const input = first === 'phone' ? phoneInput : first === 'name' ? nameInput : first === 'password' ? passwordInput : null;
    setTimeout(() => input?.current?.focus(), 300);
    return true;
  };

  const submit = async () => {
    if (showFirstError()) return;
    setBusy(true);
    setError(null);
    try {
      const session = await post<Session>('/agent/auth/register', {
        phone: form.phone,
        googleTicket: pendingGoogle?.googleTicket,
        name: form.name.trim(),
        pin,
        domicile: domicileInput(domicile) ?? undefined,
        email: pendingGoogle ? undefined : form.email.trim() || undefined,
        password: form.password || undefined,
        referralCode: normalizeReferralCode(form.referralCode) || undefined,
      });
      setPendingGoogle(null);
      setAskReferrer(!form.referralCode);
      await signIn(session);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell ref={shell} title="Daftar Agen" subtitle="Gratis, langsung aktif. Isi saldo lalu mulai jualan.">
      {notRegistered && !pendingGoogle ? (
        <View style={{ backgroundColor: colors.tealTint, borderRadius: 10, padding: 10, marginBottom: 14 }}>
          <Text style={{ color: colors.ink2, fontSize: font.small }} testID="reg-not-registered">Nomor belum terdaftar, silakan daftar.</Text>
        </View>
      ) : null}
      {pendingGoogle ? (
        <View style={{ backgroundColor: colors.tealTint, borderRadius: 10, padding: 10, marginBottom: 14 }}>
          <Text style={{ color: colors.ink2, fontSize: font.small }}>
            Akun Google {pendingGoogle.email} akan dihubungkan. Lengkapi data untuk melanjutkan.{' '}
            <Text style={{ color: colors.teal, fontWeight: '700' }} onPress={() => setPendingGoogle(null)}>Batal</Text>
          </Text>
        </View>
      ) : GOOGLE_CONFIGURED ? (
        <>
          <GoogleButton label="DAFTAR DENGAN GOOGLE" onError={setError} onNeedsPhone={() => setError(null)} />
          <OrDivider label="atau daftar dengan nomor HP" />
        </>
      ) : null}
      <Text style={{ color: colors.muted, fontSize: font.small, marginBottom: 12 }}>
        <Text style={{ color: colors.danger }}>*</Text> wajib diisi
      </Text>
      <View {...at('phone')}>
        <Field label="Nomor HP" required inputRef={phoneInput} value={form.phone} onChangeText={set('phone')} keyboardType="phone-pad" placeholder="08xxxxxxxxxx" error={errors.phone} testID="reg-phone" />
      </View>
      <View {...at('name')}>
        <Field label="Nama" required inputRef={nameInput} value={form.name} onChangeText={set('name')} placeholder="Nama lengkap" error={errors.name} testID="reg-name" />
      </View>
      <View {...at('domicile')}>
        <DomicilePicker value={domicile} onChange={setDomicile} required error={errors.domicile} />
      </View>
      {!pendingGoogle ? (
        <Field label="Email (opsional)" value={form.email} onChangeText={set('email')} autoCapitalize="none" keyboardType="email-address" placeholder="nama@email.com" />
      ) : null}
      <View {...at('password')}>
        <Field label="Password (opsional)" password inputRef={passwordInput} value={form.password} onChangeText={set('password')} placeholder="untuk masuk dengan nomor HP / email" error={errors.password} testID="reg-password" />
      </View>
      <Field label="Kode referral (opsional)" value={form.referralCode} onChangeText={set('referralCode')} onBlur={() => setForm((f) => ({ ...f, referralCode: normalizeReferralCode(f.referralCode) }))} autoCapitalize="characters" autoCorrect={false} placeholder="Kode dari mitra pengundang" testID="reg-referral" />
      <View {...at('pin')}>
        <CodeInput label="Buat PIN (6 angka)" required secure value={pin} onChange={setPin} error={errors.pin} testID="reg-pin" />
      </View>
      <View {...at('pin2')}>
        <CodeInput label="Ulangi PIN" required secure value={pin2} onChange={setPin2} error={errors.pin2} testID="reg-pin2" />
      </View>
      {error ? <Text style={{ color: colors.danger, marginBottom: 12 }}>{error}</Text> : null}
      <Button title="Daftar" onPress={submit} loading={busy} testID="reg-submit" />
      <View style={{ flexDirection: 'row', justifyContent: 'center', marginTop: 18 }}>
        <Text style={{ color: colors.muted, fontSize: font.body }}>Sudah punya akun? </Text>
        <Link href="/(auth)/login" style={{ color: colors.teal, fontWeight: '700' }}>
          Masuk
        </Link>
      </View>
    </AuthShell>
  );
}
