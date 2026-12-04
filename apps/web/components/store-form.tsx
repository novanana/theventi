"use client";

import { useState, type FormEvent } from "react";
import { WEEKDAY_LABEL, type CreateStoreInput } from "@theventi/shared";
import { Button, ErrorText, Field, Input, Select } from "./ui";

export const DEFAULT_STORE_INPUT: CreateStoreInput = {
  name: "",
  businessHours: { open: "08:00", close: "22:00" },
  employeeScale: "under5",
  payCycle: "monthly",
  weekStart: 1,
};

export function StoreForm({
  initial = DEFAULT_STORE_INPUT,
  submitLabel,
  onSubmit,
  pending,
  error,
  readOnly = false,
  hideHours = false,
}: {
  initial?: CreateStoreInput;
  submitLabel: string;
  onSubmit: (input: CreateStoreInput) => void;
  pending?: boolean;
  error?: string | null;
  readOnly?: boolean;
  /** 설정 화면에선 요일별 영업시간 패널을 따로 쓴다 */
  hideHours?: boolean;
}) {
  const [v, setV] = useState<CreateStoreInput>(initial);
  const set = <K extends keyof CreateStoreInput>(k: K, val: CreateStoreInput[K]) => setV((p) => ({ ...p, [k]: val }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(v);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset disabled={readOnly} className="space-y-4">
        <Field label="매장 이름">
          <Input value={v.name} onChange={(e) => set("name", e.target.value)} placeholder="예: 더벤티 강남역점" />
        </Field>
        {!hideHours && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="영업 시작">
            <Input
              type="time"
              value={v.businessHours.open}
              onChange={(e) => set("businessHours", { ...v.businessHours, open: e.target.value })}
            />
          </Field>
          <Field label="영업 종료">
            <Input
              type="time"
              value={v.businessHours.close}
              onChange={(e) => set("businessHours", { ...v.businessHours, close: e.target.value })}
            />
          </Field>
          <p className="col-span-2 -mt-1 text-xs text-muted">모든 요일에 적용돼요. 요일마다 다르면 매장을 만든 뒤 설정에서 바꿀 수 있어요.</p>
        </div>
        )}
        <Field
          label="상시 근로자 수"
          hint="5인 이상이면 야간·연장·휴일 가산수당이 적용됩니다. (사장님 본인 제외, 단시간 근로자 포함)"
        >
          <Select value={v.employeeScale} onChange={(e) => set("employeeScale", e.target.value as CreateStoreInput["employeeScale"])}>
            <option value="under5">5인 미만</option>
            <option value="5plus">5인 이상</option>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="급여 주기">
            <Select value={v.payCycle} onChange={(e) => set("payCycle", e.target.value as CreateStoreInput["payCycle"])}>
              <option value="monthly">월급</option>
              <option value="biweekly">2주</option>
              <option value="weekly">주급</option>
            </Select>
          </Field>
          <Field label="주 시작 요일" hint="주휴수당 계산 기준">
            <Select value={v.weekStart} onChange={(e) => set("weekStart", Number(e.target.value))}>
              {WEEKDAY_LABEL.map((d, i) => (
                <option key={d} value={i}>
                  {d}요일
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </fieldset>
      <ErrorText>{error}</ErrorText>
      {!readOnly && (
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? "저장 중…" : submitLabel}
        </Button>
      )}
    </form>
  );
}
