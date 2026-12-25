import { useState } from 'react';
import { loginDemo, type UserProfile } from '../api';

const PRESETS: Array<{
  id: 'veg_peanut' | 'jain_gluten' | 'nonveg_egg' | 'nonveg';
  label: string;
  desc: string;
}> = [
  { id: 'veg_peanut', label: 'Veg + Peanut Allergy', desc: 'Bengaluru · Budget ₹500' },
  { id: 'jain_gluten', label: 'Jain + Gluten Allergy', desc: 'Mumbai · Budget ₹600' },
  { id: 'nonveg_egg', label: 'Nonveg + Egg Allergy', desc: 'Hyderabad · Budget ₹700' },
  { id: 'nonveg', label: 'Nonveg (No Allergies)', desc: 'Delhi · Budget ₹800' },
];

export function DemoPresets({
  onSuccess,
  onError,
}: {
  onSuccess: (user: UserProfile) => void;
  onError?: (message: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);

  async function handlePreset(id: 'veg_peanut' | 'jain_gluten' | 'nonveg_egg' | 'nonveg') {
    setBusyId(id);
    try {
      const user = await loginDemo(id);
      onSuccess(user);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {PRESETS.map((p) => (
        <button
          key={p.id}
          type="button"
          disabled={busyId !== null}
          onClick={() => void handlePreset(p.id)}
          className="text-left rounded-lg border border-stone-200 bg-white px-3 py-2.5 hover:border-orange-400 hover:bg-orange-50/40 disabled:opacity-50 transition"
        >
          <div className="font-medium text-sm text-stone-900">{p.label}</div>
          <div className="text-xs text-stone-500">{p.desc}</div>
        </button>
      ))}
    </div>
  );
}
