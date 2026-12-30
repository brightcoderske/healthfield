import { proxyToBackend } from "@/lib/backend-api";
export async function POST(request: Request) { return proxyToBackend(request, "/v1/push/devices"); }
export async function DELETE(request: Request) { return proxyToBackend(request, "/v1/push/devices"); }
