"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";

export default function StoreIndex() {
  const { storeId } = useParams<{ storeId: string }>();
  const router = useRouter();
  useEffect(() => {
    router.replace(`/store/${storeId}/calendar`);
  }, [router, storeId]);
  return null;
}
