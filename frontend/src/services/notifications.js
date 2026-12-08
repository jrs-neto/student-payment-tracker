import { toast } from "sonner";

export const notificationDurations = Object.freeze({
  success: 3500,
  info: 4500,
  warning: 5500,
  error: 6500,
});

export const notifications = {
  success(message) {
    return toast.success(message, { duration: notificationDurations.success });
  },
  error(message) {
    return toast.error(message, { duration: notificationDurations.error });
  },
  info(message) {
    return toast.info(message, { duration: notificationDurations.info });
  },
  warning(message) {
    return toast.warning(message, { duration: notificationDurations.warning });
  },
};
