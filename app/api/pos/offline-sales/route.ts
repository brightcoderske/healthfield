import { proxyToBackend } from "@/lib/backend-api";

export async function POST(request: Request) { return proxyToBackend(request, "/v1/pos/offline-sales"); }
export async function PATCH(request: Request) { return proxyToBackend(request, "/v1/pos/offline-sales"); }
