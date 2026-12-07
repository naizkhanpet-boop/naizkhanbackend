'use client';

import { useCallback, useEffect, useState } from 'react';
import { adminApi, dt, money } from '@/lib/api';
import { Badge, Empty, ErrorBox, PageHeader, Pager } from '@/components/ui';

const MONTH_OPTIONS = [1, 3, 6, 12];

export default function UsersPage() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [pinResult, setPinResult] = useState(null);
  const [resettingId, setResettingId] = useState(null);
  const [plans, setPlans] = useState([]);
  const [pkgUser, setPkgUser] = useState(null);

  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page) });
    if (q.trim()) qs.set('q', q.trim());
    adminApi(`/admin/users?${qs}`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [page, q]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    adminApi('/admin/plans')
      .then((d) => setPlans(d.plans))
      .catch(() => setPlans([]));
  }, []);

  const toggleBlock = async (u) => {
    const text = u.isBlocked
      ? `${u.name}-ийн бүртгэлийг нээх үү?`
      : `${u.name}-ийн бүртгэлийг хаах уу? Түүний идэвхтэй бүх зар нуугдана.`;
    if (!window.confirm(text)) return;
    try {
      await adminApi(`/admin/users/${u.id}/block`, { method: 'POST', body: { blocked: !u.isBlocked } });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Алдаа');
    }
  };

  const resetPin = async (u) => {
    if (
      !window.confirm(
        `${u.name} (${u.phone})-ийн PIN-ийг шинэчлэх үү?\n\nЗөвхөн тухайн хүн өөрөө утсаар эсвэл Facebook-ээр хандсан бол шинэчилнэ үү.`
      )
    )
      return;
    setError('');
    setResettingId(u.id);
    try {
      const d = await adminApi(`/auth/admin/users/${u.id}/reset-pin`, { method: 'POST' });
      setPinResult({ name: d.user.name, phone: d.user.phone, pin: d.pin });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Алдаа');
    } finally {
      setResettingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Хэрэглэгчид" subtitle={data ? `${data.total} хэрэглэгч` : ''}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            load();
          }}
          className="flex gap-2"
        >
          <label>
            <span className="sr-only">Хайх</span>
            <input className="a-input" placeholder="Нэр эсвэл утас" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <button className="a-btn-dark" type="submit">
            Хайх
          </button>
        </form>
      </PageHeader>
      <ErrorBox text={error} />

      {pinResult && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-line bg-white p-5 shadow-card">
          <div>
            <p className="font-bold text-brown-muted">
              {pinResult.name} ({pinResult.phone})-ийн шинэ түр PIN:
            </p>
            <p className="mt-1 text-4xl font-black tracking-[0.4em] text-brown">{pinResult.pin}</p>
            <p className="mt-2 text-sm font-bold text-brown-muted">
              Энэ PIN-ийг зөвхөн тухайн хүнд хэлнэ. Энэ цонхыг хаасны дараа PIN дахин харагдахгүй.
            </p>
          </div>
          <button type="button" className="a-btn-dark" onClick={() => setPinResult(null)}>
            Хаах
          </button>
        </div>
      )}

      {pkgUser && <PackagePanel user={pkgUser} plans={plans} onClose={() => setPkgUser(null)} onChanged={load} />}

      {!data ? (
        <p className="font-bold text-brown-muted">Ачаалж байна...</p>
      ) : data.items.length === 0 ? (
        <Empty text="Хэрэглэгч олдсонгүй" />
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-white shadow-card">
          <table className="w-full min-w-[1000px]">
            <thead className="border-b-2 border-line">
              <tr>
                <th className="a-th">Нэр</th>
                <th className="a-th">Утас</th>
                <th className="a-th">Багц</th>
                <th className="a-th">Зар</th>
                <th className="a-th">Төлсөн</th>
                <th className="a-th">Бүртгүүлсэн</th>
                <th className="a-th">Сүүлд орсон</th>
                <th className="a-th" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((u) => (
                <tr key={u.id} className="border-b border-line last:border-0">
                  <td className="a-td font-black">
                    {u.name} {u.isBlocked && <Badge label="Хаагдсан" cls="bg-coral-soft text-berry-dark" />}
                  </td>
                  <td className="a-td">{u.phone}</td>
                  <td className="a-td">
                    {u.subscription ? (
                      <span className="flex flex-col">
                        <span className="font-black">{u.subscription.planLabel}</span>
                        <span className="text-xs font-bold text-brown-muted">{dt(u.subscription.expiresAt)} хүртэл</span>
                      </span>
                    ) : (
                      <span className="text-brown-muted">—</span>
                    )}
                  </td>
                  <td className="a-td">{u.listingsCount}</td>
                  <td className="a-td">{money(u.paidTotal)}</td>
                  <td className="a-td">{dt(u.createdAt)}</td>
                  <td className="a-td">{dt(u.lastLoginAt)}</td>
                  <td className="a-td">
                    <div className="flex justify-end gap-2">
                      <button type="button" className="a-btn-ghost" onClick={() => setPkgUser(u)}>
                        Багц
                      </button>
                      <button type="button" className="a-btn-ghost" disabled={resettingId === u.id} onClick={() => resetPin(u)}>
                        {resettingId === u.id ? '...' : 'PIN шинэчлэх'}
                      </button>
                      <button type="button" className={u.isBlocked ? 'a-btn-ok' : 'a-btn-ghost'} onClick={() => toggleBlock(u)}>
                        {u.isBlocked ? 'Нээх' : 'Хаах'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={page} pages={data.pages} onPage={setPage} />}
    </div>
  );
}

function PackagePanel({ user, plans, onClose, onChanged }) {
  const [subs, setSubs] = useState(null);
  const [planId, setPlanId] = useState(plans[0]?.id || '');
  const [months, setMonths] = useState(1);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadSubs = useCallback(() => {
    adminApi(`/admin/users/${user.id}/subscriptions`)
      .then((d) => setSubs(d.items))
      .catch((e) => setError(e.message));
  }, [user.id]);

  useEffect(() => {
    loadSubs();
  }, [loadSubs]);

  useEffect(() => {
    if (!planId && plans[0]) setPlanId(plans[0].id);
  }, [plans, planId]);

  const plan = plans.find((p) => p.id === planId);
  const suggested = plan ? plan.prices?.[String(months)] ?? plan.price * months : 0;

  const grant = async (e) => {
    e.preventDefault();
    if (!plan) return;
    const finalAmount = amount === '' ? suggested : Number(amount);
    if (!window.confirm(`${user.name}-д "${plan.label}" багцыг ${months} сараар ${money(finalAmount)}-өөр идэвхжүүлэх үү?`)) return;
    setBusy(true);
    setError('');
    try {
      await adminApi(`/admin/users/${user.id}/subscriptions`, {
        method: 'POST',
        body: { plan: plan.id, months, amount: finalAmount, note: note.trim() || undefined }
      });
      setAmount('');
      setNote('');
      loadSubs();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Алдаа');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (s) => {
    if (!window.confirm(`"${s.planLabel}" багцыг цуцлах уу? Багцаар оруулсан идэвхтэй зарууд дуусна.`)) return;
    setError('');
    try {
      await adminApi(`/admin/subscriptions/${s.id}/cancel`, { method: 'POST' });
      loadSubs();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Алдаа');
    }
  };

  const isActive = (s) => !s.cancelledAt && new Date(s.expiresAt) > new Date();

  return (
    <div className="flex flex-col gap-4 rounded-2xl border-2 border-line bg-white p-5 shadow-card">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-black text-brown">
          Багц · {user.name} ({user.phone})
        </h2>
        <button type="button" className="a-btn-ghost" onClick={onClose}>
          Хаах
        </button>
      </div>
      <ErrorBox text={error} />

      <form onSubmit={grant} className="grid gap-3 sm:grid-cols-5">
        <label className="flex flex-col gap-1 text-sm font-black sm:col-span-2">
          Багц
          <select className="a-input" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} · {p.quota} зар · {money(p.price)}/сар
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-black">
          Хугацаа
          <select className="a-input" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            {MONTH_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m} сар
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-black">
          Төлсөн дүн
          <input
            className="a-input"
            inputMode="numeric"
            placeholder={String(suggested)}
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
          />
        </label>
        <div className="flex items-end">
          <button type="submit" className="a-btn-dark w-full" disabled={busy || !plan}>
            {busy ? '...' : 'Идэвхжүүлэх'}
          </button>
        </div>
        <label className="flex flex-col gap-1 text-sm font-black sm:col-span-5">
          Тэмдэглэл (гүйлгээний утга, урамшуулал г.м.)
          <input className="a-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="text-sm font-bold text-brown-muted sm:col-span-5">
          Санал болгох дүн: {money(suggested)} (3 сар 10% хямд, 12 сар = 10 сарын үнэ). Үнэгүй урамшуулал бол 0 гэж бичнэ.
          Ижил багц идэвхтэй байвал хугацааг нь сунгана.
        </p>
      </form>

      <div className="flex flex-col gap-2">
        <h3 className="font-black">Багцын түүх</h3>
        {subs === null ? (
          <p className="font-bold text-brown-muted">Ачаалж байна...</p>
        ) : subs.length === 0 ? (
          <p className="font-bold text-brown-muted">Багц аваагүй</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {subs.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-line px-4 py-3">
                <span className="flex flex-col">
                  <span className="font-black">
                    {s.planLabel} · {s.used ?? 0}/{s.quota} зар
                  </span>
                  <span className="text-sm font-bold text-brown-muted">
                    {dt(s.startsAt)} – {dt(s.expiresAt)} · {money(s.amount)}
                    {s.note ? ` · ${s.note}` : ''}
                  </span>
                </span>
                {isActive(s) ? (
                  <button type="button" className="a-btn-ghost" onClick={() => cancel(s)}>
                    Цуцлах
                  </button>
                ) : (
                  <Badge label={s.cancelledAt ? 'Цуцлагдсан' : 'Дууссан'} cls="bg-sand text-brown-muted" />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}