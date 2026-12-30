export const keys = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" }

export function subscription(id: string): { endpoint: string, keys: typeof keys } {
  return { endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys }
}
