import { Link, useRouter } from 'expo-router';
import { isValidIndoMobile, normalizeIndonesianMobile } from 'pulsa-juan-common';
import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { ApiError, IS_MOCK, post } from '../../src/api/client';
import { Session } from '../../src/api/types';
import { AuthShell, OrDivider } from '../../src/auth/AuthShell';
import { GOOGLE_CONFIGURED, GoogleButton } from '../../src/auth/GoogleButton';
import { useAuth } from '../../src/auth/useAuth';
import { Button, CodeInput, Field } from '../../src/components/ui';
import { openLink } from '../../src/openLink';
import { colors, font } from '../../src/theme';

/** Body the server sends back for POST /agent/auth/phone-status. */
interface PhoneStatus {
  registered: boolean;
  hasPin: boolean;
  locked: boolean;
  disabled: boolean;
  csWhatsapp: string;
}

type Step = 'phone' | 'pin' | 'password' | 'locked';

/**
 * Sign-in screen in two steps (meeting 5 Dec 2026): the number first, then the PIN. An unknown number
 * goes to Daftar; a locked account shows the CS WhatsApp button. Google and email / password stay.
 */
export default function LoginScreen() {
  const signIn = useAuth((s) => s.signIn);
  const signedOutReason = useAuth((s) => s.signedOutReason);
  const setSignedOutReason = useAuth((s) => s.setSignedOutReason);
  const router = useRouter();
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [noPin, setNoPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [csWhatsapp, setCsWhatsapp] = useState('');
  const [waitUntil, setWaitUntil] = useState<number | null>(null);
  const waitSeconds = useCountdown(waitUntil);

  const showLocked = (wa: unknown) => {
    setCsWhatsapp(typeof wa === 'string' ? wa : '');
    setStep('locked');
  };

  const checkPhone = async () => {
    const normalized = normalizeIndonesianMobile(phone);
    if (!isValidIndoMobile(normalized)) {
      setError('Masukkan nomor HP yang benar, mis. 0812xxxxxxx');
      return;
    }
    setBusy(true);
    setError(null);
    setNoPin(false);
    setSignedOutReason(null);
    try {
      const s = await post<PhoneStatus>('/agent/auth/phone-status', { phone: normalized });
      if (!s.registered) {
        router.push({ pathname: '/(auth)/register', params: { phone: normalized, notRegistered: '1' } });
      } else if (s.locked) {
        showLocked(s.csWhatsapp);
      } else if (s.disabled) {
        setError('Akun dinonaktifkan. Hubungi CS.');
      } else if (!s.hasPin) {
        setNoPin(true);
        setError('Akun ini belum punya PIN. Masuk dengan Google, atau buat PIN lewat "Lupa PIN?".');
      } else {
        setPin('');
        setStep('pin');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const run = async (fn: () => Promise<Session>) => {
    setBusy(true);
    setError(null);
    setSignedOutReason(null);
    try {
      await signIn(await fn());
    } catch (e) {
      const err = e as ApiError;
      setPin('');
      if (err.code === 'ACCOUNT_LOCKED') return showLocked(err.extra?.csWhatsapp);
      if (err.code === 'PIN_WAIT' && err.extra?.waitUntil) setWaitUntil(new Date(String(err.extra.waitUntil)).getTime());
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const loginPin = (value = pin) => run(() => post<Session>('/agent/auth/login/pin', { phone: normalizeIndonesianMobile(phone), pin: value }));
  const loginPassword = () => run(() => post<Session>('/agent/auth/login', { identifier, password }));
  const waiting = waitSeconds > 0;

  if (step === 'locked') {
    const wa = csWhatsapp.replace(/\D/g, '');
    return (
      <AuthShell logo title="Akun dikunci" subtitle="Demi keamanan saldo kamu">
        <Text style={{ color: colors.ink, fontSize: font.body, marginBottom: 16, lineHeight: 21 }} testID="login-locked">
          Akun dikunci karena salah PIN 10 kali. Saldo dibekukan sementara. Hubungi CS untuk membuka kunci akun.
        </Text>
        {wa ? (
          <Button title="Hubungi CS via WhatsApp" icon="logo-whatsapp" onPress={() => openLink(`https://wa.me/${wa}`)} testID="login-locked-cs" />
        ) : (
          <Text style={{ color: colors.muted, marginBottom: 8 }}>Hubungi CS Murah Kuota.</Text>
        )}
        <Pressable onPress={() => { setStep('phone'); setError(null); }} style={{ alignItems: 'center', marginTop: 14 }}>
          <Text style={{ color: colors.teal, fontWeight: '600' }}>Kembali</Text>
        </Pressable>
      </AuthShell>
    );
  }

  return (
    <AuthShell logo title="Murah Kuota" subtitle="Aplikasi mitra agen pulsa & pembayaran">
      {signedOutReason ? (
        <View style={{ backgroundColor: '#FFF4E5', borderRadius: 10, padding: 10, marginBottom: 14 }}>
          <Text style={{ color: colors.ink2, fontSize: font.small }}>{signedOutReason}</Text>
        </View>
      ) : null}
      {step === 'phone' ? (
        <>
          {GOOGLE_CONFIGURED ? (
            <>
              <GoogleButton onError={setError} onNeedsPhone={() => router.push('/(auth)/register')} />
              <OrDivider />
            </>
          ) : null}
          <Field
            label="Nomor HP"
            value={phone}
            onChangeText={(v) => { setPhone(v); setError(null); }}
            keyboardType="phone-pad"
            placeholder="08xxxxxxxxxx"
            returnKeyType="next"
            onSubmitEditing={checkPhone}
            testID="login-phone"
          />
          {error ? <Text style={{ color: colors.danger, marginBottom: 12 }}>{error}</Text> : null}
          {noPin ? (
            <Link href="/(auth)/forgot-pin" style={{ color: colors.teal, fontWeight: '600', marginBottom: 12 }}>Lupa PIN?</Link>
          ) : null}
          <Button title="Lanjut" onPress={checkPhone} loading={busy} testID="login-next" />
          <Pressable onPress={() => { setStep('password'); setError(null); }} style={{ alignItems: 'center', marginTop: 12 }}>
            <Text style={{ color: colors.teal, fontWeight: '600', fontSize: font.body }}>Masuk dengan email / password</Text>
          </Pressable>
        </>
      ) : step === 'pin' ? (
        <>
          <Text style={{ color: colors.ink2, fontSize: font.body, marginBottom: 12 }}>
            Masukkan PIN untuk <Text style={{ fontWeight: '700', color: colors.ink }}>{normalizeIndonesianMobile(phone)}</Text>
          </Text>
          <CodeInput
            label="PIN"
            secure
            autoFocus
            value={pin}
            disabled={waiting || busy}
            onChange={(v) => {
              setPin(v);
              if (v.length === 6) loginPin(v);
            }}
            testID="login-pin"
          />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: -6, marginBottom: 12 }}>
            <Pressable onPress={() => { setStep('phone'); setPin(''); setError(null); setWaitUntil(null); }}>
              <Text style={{ color: colors.teal, fontWeight: '600', fontSize: font.small }}>Ganti nomor</Text>
            </Pressable>
            <Link href="/(auth)/forgot-pin" style={{ color: colors.teal, fontWeight: '600', fontSize: font.small }}>
              Lupa PIN?
            </Link>
          </View>
          {waiting ? (
            <Text style={{ color: colors.warning, marginBottom: 12, fontWeight: '600' }} testID="login-pin-wait">
              Coba lagi dalam {waitSeconds} detik
            </Text>
          ) : null}
          {error ? <Text style={{ color: colors.danger, marginBottom: 12 }}>{error}</Text> : null}
          <Button title="Masuk" onPress={() => loginPin()} loading={busy} disabled={pin.length !== 6 || waiting} />
        </>
      ) : (
        <>
          <Field label="Email atau nomor HP" value={identifier} onChangeText={setIdentifier} autoCapitalize="none" keyboardType="email-address" placeholder="nama@email.com / 08xx" />
          <Field label="Password" value={password} onChangeText={setPassword} password placeholder="••••••" />
          {error ? <Text style={{ color: colors.danger, marginBottom: 12 }}>{error}</Text> : null}
          <Button title="Masuk" onPress={loginPassword} loading={busy} disabled={!identifier || !password} />
          <Pressable onPress={() => { setStep('phone'); setError(null); }} style={{ alignItems: 'center', marginTop: 12 }}>
            <Text style={{ color: colors.teal, fontWeight: '600', fontSize: font.body }}>Masuk dengan nomor HP & PIN</Text>
          </Pressable>
        </>
      )}
      {IS_MOCK ? <Text style={{ color: colors.muted, fontSize: font.small, marginTop: 12 }}>Mode demo: isi nomor HP dan PIN apa saja untuk masuk.</Text> : null}
      <View style={{ flexDirection: 'row', justifyContent: 'center', marginTop: 18 }}>
        <Text style={{ color: colors.muted }}>Belum punya akun? </Text>
        <Link href="/(auth)/register" style={{ color: colors.teal, fontWeight: '700' }}>
          Daftar
        </Link>
      </View>
    </AuthShell>
  );
}

/** Countdown hook: whole seconds left until `until` (a time in ms), ticking every second; 0 once it has passed or is null. */
function useCountdown(until: number | null) {
  const left = () => (until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0);
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    setSeconds(left());
    if (!until) return;
    const t = setInterval(() => {
      const s = left();
      setSeconds(s);
      if (s === 0) clearInterval(t);
    }, 1000);
    return () => clearInterval(t);
  }, [until]); // eslint-disable-line react-hooks/exhaustive-deps
  return seconds;
}
