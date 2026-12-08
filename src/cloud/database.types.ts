/**
 * Database types matching `supabase/migrations/20261208000000_projects.sql`.
 * Refresh with `npx supabase gen types typescript --linked > src/cloud/database.types.ts`
 * once the hosted Supabase project is provisioned.
 */
export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      projects: {
        Row: {
          box_count: number | null;
          created_at: string;
          doc: Json;
          id: string;
          name: string;
          owner_id: string;
          revision: number;
          share_id: string | null;
          updated_at: string;
        };
        Insert: {
          box_count?: never;
          created_at?: string;
          doc: Json;
          id?: string;
          name?: string;
          owner_id?: string;
          revision?: number;
          share_id?: string | null;
          updated_at?: string;
        };
        Update: {
          box_count?: never;
          created_at?: string;
          doc?: Json;
          id?: string;
          name?: string;
          owner_id?: string;
          revision?: number;
          share_id?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      get_shared_project: {
        Args: {
          p_share_id: string;
        };
        Returns: {
          doc: Json;
          name: string;
          updated_at: string;
        }[];
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
