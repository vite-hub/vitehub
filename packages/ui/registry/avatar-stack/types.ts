export interface AvatarStackPerson {
  id: string;
  name: string;
  image?: string;
  user?: string;
  color?: string;
}

export type AvatarStackSize = "sm" | "md" | "lg";
export type AvatarStackVariant = "solid" | "outline";

export interface AvatarStackProps {
  people: AvatarStackPerson[];
  max?: number | null;
  size?: AvatarStackSize;
  variant?: AvatarStackVariant;
}
