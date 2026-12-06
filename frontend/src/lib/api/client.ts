import axios from "axios";
import { getStoredApiKey } from "@/hooks/useApiKey";
import { getDeviceId } from "@/hooks/useDeviceId";

const apiClient = axios.create({
  baseURL: "",
  timeout: 120000,
  headers: { "Content-Type": "application/json" },
});

// Attach API key + device id on every request.
// user_id is NEVER sent by the client — resolved server-side.
// device_id is the identity anchor: it survives API key changes so the
// server keeps returning the same user (and their documents).
apiClient.interceptors.request.use((config) => {
  if (typeof window !== "undefined") {
    const key = getStoredApiKey();
    if (key) config.headers["X-AI-Api-Key"] = key;
    const deviceId = getDeviceId();
    if (deviceId) config.headers["X-Device-Id"] = deviceId;
  }
  return config;
});

apiClient.interceptors.response.use(
  (res) => res,
  (err) => Promise.reject(err)
);

export default apiClient;
