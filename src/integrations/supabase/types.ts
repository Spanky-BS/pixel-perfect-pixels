export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      ai_suggestions: {
        Row: {
          confidence: string | null
          created_at: string
          id: string
          job_id: string
          kind: string
          payload: NonNullable<Json>
          state: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          confidence?: string | null
          created_at?: string
          id?: string
          job_id: string
          kind: string
          payload?: NonNullable<Json>
          state?: string
          user_id?: string
        }
        Update: {
          confidence?: string | null
          created_at?: string
          id?: string
          job_id?: string
          kind?: string
          payload?: NonNullable<Json>
          state?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_suggestions_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      bexio_sync: {
        Row: {
          bexio_id: string | null
          created_at: string
          entity: string
          entity_id: string
          id: string
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bexio_id?: string | null
          created_at?: string
          entity: string
          entity_id: string
          id?: string
          status?: string
          user_id?: string
        }
        Update: {
          bexio_id?: string | null
          created_at?: string
          entity?: string
          entity_id?: string
          id?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      cost_estimate_items: {
        Row: {
          amount: number
          created_at: string
          description: string
          details: NonNullable<Json>
          estimate_id: string
          id: string
          section: string
          sort_order: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          created_at?: string
          description?: string
          details?: NonNullable<Json>
          estimate_id: string
          id?: string
          section?: string
          sort_order?: number
          user_id?: string
        }
        Update: {
          amount?: number
          created_at?: string
          description?: string
          details?: NonNullable<Json>
          estimate_id?: string
          id?: string
          section?: string
          sort_order?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cost_estimate_items_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "cost_estimates"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_estimates: {
        Row: {
          confidence: string
          created_at: string
          id: string
          job_id: string
          notes: string | null
          tolerance: number
          updated_at: string
          user_id: string
          version: number
          visibility: string
        }
        ComputedFields: never
        Insert: {
          confidence?: string
          created_at?: string
          id?: string
          job_id: string
          notes?: string | null
          tolerance?: number
          updated_at?: string
          user_id?: string
          version?: number
          visibility?: string
        }
        Update: {
          confidence?: string
          created_at?: string
          id?: string
          job_id?: string
          notes?: string | null
          tolerance?: number
          updated_at?: string
          user_id?: string
          version?: number
          visibility?: string
        }
        Relationships: [
          {
            foreignKeyName: "cost_estimates_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_invoice_counters: {
        Row: {
          last_seq: number
          prefix: string
          user_id: string
          year: number
        }
        ComputedFields: never
        Insert: {
          last_seq?: number
          prefix: string
          user_id?: string
          year: number
        }
        Update: {
          last_seq?: number
          prefix?: string
          user_id?: string
          year?: number
        }
        Relationships: []
      }
      customer_invoices: {
        Row: {
          akonto_deducted: number
          amount_due: number
          billing_address: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancels_invoice_id: string | null
          created_at: string
          due_date: string
          id: string
          invoice_date: string
          job_id: string
          kind: string
          lines: NonNullable<Json>
          net: number
          number: string
          paid_at: string | null
          pdf_path: string | null
          released_at: string | null
          rubric_texts: NonNullable<Json>
          sent_at: string | null
          snapshot: Json | null
          status: string
          terms_text: string | null
          title: string
          total: number
          user_id: string
          vat: number
          vat_rate: number
          invoice_akonto_locked: boolean | null
        }
        ComputedFields: "invoice_akonto_locked"
        Insert: {
          akonto_deducted?: number
          amount_due?: number
          billing_address?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancels_invoice_id?: string | null
          created_at?: string
          due_date: string
          id?: string
          invoice_date?: string
          job_id: string
          kind?: string
          lines?: NonNullable<Json>
          net?: number
          number: string
          paid_at?: string | null
          pdf_path?: string | null
          released_at?: string | null
          rubric_texts?: NonNullable<Json>
          sent_at?: string | null
          snapshot?: Json | null
          status?: string
          terms_text?: string | null
          title?: string
          total?: number
          user_id?: string
          vat?: number
          vat_rate?: number
        }
        Update: {
          akonto_deducted?: number
          amount_due?: number
          billing_address?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancels_invoice_id?: string | null
          created_at?: string
          due_date?: string
          id?: string
          invoice_date?: string
          job_id?: string
          kind?: string
          lines?: NonNullable<Json>
          net?: number
          number?: string
          paid_at?: string | null
          pdf_path?: string | null
          released_at?: string | null
          rubric_texts?: NonNullable<Json>
          sent_at?: string | null
          snapshot?: Json | null
          status?: string
          terms_text?: string | null
          title?: string
          total?: number
          user_id?: string
          vat?: number
          vat_rate?: number
        }
        Relationships: [
          {
            foreignKeyName: "customer_invoices_cancels_invoice_id_fkey"
            columns: ["cancels_invoice_id"]
            isOneToOne: false
            referencedRelation: "customer_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_invoices_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          city: string | null
          company_name: string | null
          created_at: string
          email: string | null
          first_name: string | null
          id: string
          last_name: string | null
          notes: string | null
          phone: string | null
          street: string | null
          updated_at: string
          user_id: string
          zip: string | null
        }
        ComputedFields: never
        Insert: {
          city?: string | null
          company_name?: string | null
          created_at?: string
          email?: string | null
          first_name?: string | null
          id?: string
          last_name?: string | null
          notes?: string | null
          phone?: string | null
          street?: string | null
          updated_at?: string
          user_id?: string
          zip?: string | null
        }
        Update: {
          city?: string | null
          company_name?: string | null
          created_at?: string
          email?: string | null
          first_name?: string | null
          id?: string
          last_name?: string | null
          notes?: string | null
          phone?: string | null
          street?: string | null
          updated_at?: string
          user_id?: string
          zip?: string | null
        }
        Relationships: []
      }
      job_documents: {
        Row: {
          analyzed_at: string | null
          created_at: string
          description: string | null
          file_name: string
          file_type: string
          id: string
          job_id: string
          mime_type: string | null
          storage_path: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          analyzed_at?: string | null
          created_at?: string
          description?: string | null
          file_name?: string
          file_type?: string
          id?: string
          job_id: string
          mime_type?: string | null
          storage_path: string
          user_id?: string
        }
        Update: {
          analyzed_at?: string | null
          created_at?: string
          description?: string | null
          file_name?: string
          file_type?: string
          id?: string
          job_id?: string
          mime_type?: string | null
          storage_path?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_documents_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      job_photos: {
        Row: {
          analyzed_at: string | null
          category: string | null
          created_at: string
          description: string | null
          id: string
          job_id: string
          storage_path: string
          taken_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          analyzed_at?: string | null
          category?: string | null
          created_at?: string
          description?: string | null
          id?: string
          job_id: string
          storage_path: string
          taken_at?: string
          user_id?: string
        }
        Update: {
          analyzed_at?: string | null
          category?: string | null
          created_at?: string
          description?: string | null
          id?: string
          job_id?: string
          storage_path?: string
          taken_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_photos_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      jobs: {
        Row: {
          appointment_at: string | null
          cancellation_reason: string | null
          cancelled_at: string | null
          city: string | null
          completed_at: string | null
          completion_notes: string | null
          created_at: string
          customer_id: string | null
          customer_request: string | null
          id: string
          internal_notes: string | null
          job_type: string
          lifecycle_status: string
          notes: string | null
          offer_discount_percent: number
          offer_exclusions: Json | null
          offer_pricing_mode: string
          offer_rubric_texts: NonNullable<Json>
          offer_text_rows: NonNullable<Json>
          problem_description: string | null
          report_content_hash: string | null
          report_created_at: string | null
          report_issued_at: string | null
          report_number: string | null
          report_pdf_history: string[]
          report_pdf_path: string | null
          signature_path: string | null
          status: string
          street: string | null
          title: string
          updated_at: string
          user_id: string
          work_confirmed: boolean
          zip: string | null
          job_is_closed: boolean | null
        }
        ComputedFields: "job_is_closed"
        Insert: {
          appointment_at?: string | null
          cancellation_reason?: string | null
          cancelled_at?: string | null
          city?: string | null
          completed_at?: string | null
          completion_notes?: string | null
          created_at?: string
          customer_id?: string | null
          customer_request?: string | null
          id?: string
          internal_notes?: string | null
          job_type?: string
          lifecycle_status?: string
          notes?: string | null
          offer_discount_percent?: number
          offer_exclusions?: Json | null
          offer_pricing_mode?: string
          offer_rubric_texts?: NonNullable<Json>
          offer_text_rows?: NonNullable<Json>
          problem_description?: string | null
          report_content_hash?: string | null
          report_created_at?: string | null
          report_issued_at?: string | null
          report_number?: string | null
          report_pdf_history?: string[]
          report_pdf_path?: string | null
          signature_path?: string | null
          status?: string
          street?: string | null
          title: string
          updated_at?: string
          user_id?: string
          work_confirmed?: boolean
          zip?: string | null
        }
        Update: {
          appointment_at?: string | null
          cancellation_reason?: string | null
          cancelled_at?: string | null
          city?: string | null
          completed_at?: string | null
          completion_notes?: string | null
          created_at?: string
          customer_id?: string | null
          customer_request?: string | null
          id?: string
          internal_notes?: string | null
          job_type?: string
          lifecycle_status?: string
          notes?: string | null
          offer_discount_percent?: number
          offer_exclusions?: Json | null
          offer_pricing_mode?: string
          offer_rubric_texts?: NonNullable<Json>
          offer_text_rows?: NonNullable<Json>
          problem_description?: string | null
          report_content_hash?: string | null
          report_created_at?: string | null
          report_issued_at?: string | null
          report_number?: string | null
          report_pdf_history?: string[]
          report_pdf_path?: string | null
          signature_path?: string | null
          status?: string
          street?: string | null
          title?: string
          updated_at?: string
          user_id?: string
          work_confirmed?: boolean
          zip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "jobs_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      labour_items: {
        Row: {
          confidence: string | null
          created_at: string
          description: string
          discount: number
          hourly_rate: number
          hours: number
          id: string
          item_type: string
          job_id: string
          notes: string | null
          parent_id: string | null
          rubric: string | null
          sort_order: number
          source: string
          updated_at: string
          user_id: string
          work_key: string | null
        }
        ComputedFields: never
        Insert: {
          confidence?: string | null
          created_at?: string
          description?: string
          discount?: number
          hourly_rate?: number
          hours?: number
          id?: string
          item_type?: string
          job_id: string
          notes?: string | null
          parent_id?: string | null
          rubric?: string | null
          sort_order?: number
          source?: string
          updated_at?: string
          user_id?: string
          work_key?: string | null
        }
        Update: {
          confidence?: string | null
          created_at?: string
          description?: string
          discount?: number
          hourly_rate?: number
          hours?: number
          id?: string
          item_type?: string
          job_id?: string
          notes?: string | null
          parent_id?: string | null
          rubric?: string | null
          sort_order?: number
          source?: string
          updated_at?: string
          user_id?: string
          work_key?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "labour_items_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "labour_items_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "labour_items"
            referencedColumns: ["id"]
          },
        ]
      }
      labour_time_entries: {
        Row: {
          created_at: string
          end_at: string | null
          hours: number
          id: string
          job_id: string
          labour_item_id: string | null
          notes: string | null
          start_at: string | null
          technician: string | null
          user_id: string
          worked_on: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          end_at?: string | null
          hours?: number
          id?: string
          job_id: string
          labour_item_id?: string | null
          notes?: string | null
          start_at?: string | null
          technician?: string | null
          user_id?: string
          worked_on?: string | null
        }
        Update: {
          created_at?: string
          end_at?: string | null
          hours?: number
          id?: string
          job_id?: string
          labour_item_id?: string | null
          notes?: string | null
          start_at?: string | null
          technician?: string | null
          user_id?: string
          worked_on?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "labour_time_entries_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "labour_time_entries_labour_item_id_fkey"
            columns: ["labour_item_id"]
            isOneToOne: false
            referencedRelation: "labour_items"
            referencedColumns: ["id"]
          },
        ]
      }
      material_categories: {
        Row: {
          created_at: string
          id: string
          name: string
          sort_order: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          sort_order?: number
          user_id?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          sort_order?: number
          user_id?: string
        }
        Relationships: []
      }
      material_requirements: {
        Row: {
          actual_quantity: number | null
          category_id: string | null
          confidence: string | null
          created_at: string
          description: string
          dimensions: string | null
          discount: number
          finish: string | null
          id: string
          job_id: string
          notes: string | null
          preferred_brand: string | null
          product_id: string | null
          quantity: number
          rubric: string | null
          sort_order: number
          source: string
          status: string
          unit: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          actual_quantity?: number | null
          category_id?: string | null
          confidence?: string | null
          created_at?: string
          description?: string
          dimensions?: string | null
          discount?: number
          finish?: string | null
          id?: string
          job_id: string
          notes?: string | null
          preferred_brand?: string | null
          product_id?: string | null
          quantity?: number
          rubric?: string | null
          sort_order?: number
          source?: string
          status?: string
          unit?: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          actual_quantity?: number | null
          category_id?: string | null
          confidence?: string | null
          created_at?: string
          description?: string
          dimensions?: string | null
          discount?: number
          finish?: string | null
          id?: string
          job_id?: string
          notes?: string | null
          preferred_brand?: string | null
          product_id?: string | null
          quantity?: number
          rubric?: string | null
          sort_order?: number
          source?: string
          status?: string
          unit?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "material_requirements_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "material_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "material_requirements_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "material_requirements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      open_questions: {
        Row: {
          created_at: string
          id: string
          job_id: string
          source: string
          status: string
          text: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          job_id: string
          source?: string
          status?: string
          text?: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          created_at?: string
          id?: string
          job_id?: string
          source?: string
          status?: string
          text?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "open_questions_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      product_price_history: {
        Row: {
          created_at: string
          id: string
          invoice_date: string | null
          product_id: string
          purchase_price: number
          supplier_invoice_id: string | null
          supplier_name: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          invoice_date?: string | null
          product_id: string
          purchase_price: number
          supplier_invoice_id?: string | null
          supplier_name?: string | null
          user_id?: string
        }
        Update: {
          created_at?: string
          id?: string
          invoice_date?: string | null
          product_id?: string
          purchase_price?: number
          supplier_invoice_id?: string | null
          supplier_name?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_price_history_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_price_history_supplier_invoice_id_fkey"
            columns: ["supplier_invoice_id"]
            isOneToOne: false
            referencedRelation: "supplier_invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          active: boolean
          category_id: string | null
          created_at: string
          description: string | null
          id: string
          last_purchase_date: string | null
          manufacturer: string | null
          manufacturer_article_no: string | null
          markup: number | null
          name: string
          notes: string | null
          purchase_price: number | null
          sales_price: number | null
          source: string
          supplier_article_no: string | null
          supplier_name: string | null
          unit: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          category_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          last_purchase_date?: string | null
          manufacturer?: string | null
          manufacturer_article_no?: string | null
          markup?: number | null
          name?: string
          notes?: string | null
          purchase_price?: number | null
          sales_price?: number | null
          source?: string
          supplier_article_no?: string | null
          supplier_name?: string | null
          unit?: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          active?: boolean
          category_id?: string | null
          created_at?: string
          description?: string | null
          id?: string
          last_purchase_date?: string | null
          manufacturer?: string | null
          manufacturer_article_no?: string | null
          markup?: number | null
          name?: string
          notes?: string | null
          purchase_price?: number | null
          sales_price?: number | null
          source?: string
          supplier_article_no?: string | null
          supplier_name?: string | null
          unit?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "material_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          display_name: string | null
          email: string | null
          id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          display_name?: string | null
          email?: string | null
          id: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          email?: string | null
          id?: string
        }
        Relationships: []
      }
      quotations: {
        Row: {
          confirmed_at: string | null
          created_at: string
          id: string
          job_id: string | null
          pdf_issued_at: string | null
          pdf_path: string | null
          sent_at: string | null
          snapshot: Json | null
          status: string
          total: number | null
          user_id: string
          version: number | null
        }
        ComputedFields: never
        Insert: {
          confirmed_at?: string | null
          created_at?: string
          id?: string
          job_id?: string | null
          pdf_issued_at?: string | null
          pdf_path?: string | null
          sent_at?: string | null
          snapshot?: Json | null
          status?: string
          total?: number | null
          user_id?: string
          version?: number | null
        }
        Update: {
          confirmed_at?: string | null
          created_at?: string
          id?: string
          job_id?: string | null
          pdf_issued_at?: string | null
          pdf_path?: string | null
          sent_at?: string | null
          snapshot?: Json | null
          status?: string
          total?: number | null
          user_id?: string
          version?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "quotations_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      save_operations: {
        Row: {
          created_at: string
          job_id: string
          kind: string
          operation_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          job_id: string
          kind: string
          operation_id: string
          user_id?: string
        }
        Update: {
          created_at?: string
          job_id?: string
          kind?: string
          operation_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "save_operations_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      selected_products: {
        Row: {
          created_at: string
          id: string
          is_preferred: boolean
          material_id: string | null
          supplier_product_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          is_preferred?: boolean
          material_id?: string | null
          supplier_product_id?: string | null
          user_id?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_preferred?: boolean
          material_id?: string | null
          supplier_product_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "selected_products_material_id_fkey"
            columns: ["material_id"]
            isOneToOne: false
            referencedRelation: "material_requirements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "selected_products_supplier_product_id_fkey"
            columns: ["supplier_product_id"]
            isOneToOne: false
            referencedRelation: "supplier_products"
            referencedColumns: ["id"]
          },
        ]
      }
      service_additional_costs: {
        Row: {
          created_at: string
          description: string
          id: string
          job_id: string
          kind: string
          price: number
          quantity: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string
          id?: string
          job_id: string
          kind?: string
          price?: number
          quantity?: number
          user_id?: string
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          job_id?: string
          kind?: string
          price?: number
          quantity?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_additional_costs_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      service_labour_entries: {
        Row: {
          created_at: string
          description: string
          end_at: string | null
          hourly_rate: number
          hours: number
          id: string
          job_id: string
          start_at: string | null
          technician: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string
          end_at?: string | null
          hourly_rate?: number
          hours?: number
          id?: string
          job_id: string
          start_at?: string | null
          technician?: string | null
          user_id?: string
        }
        Update: {
          created_at?: string
          description?: string
          end_at?: string | null
          hourly_rate?: number
          hours?: number
          id?: string
          job_id?: string
          start_at?: string | null
          technician?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_labour_entries_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      service_material_entries: {
        Row: {
          created_at: string
          description: string
          id: string
          job_id: string
          notes: string | null
          purchase_price: number | null
          quantity: number
          sales_price: number
          supplier: string | null
          supplier_article_no: string | null
          unit: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string
          id?: string
          job_id: string
          notes?: string | null
          purchase_price?: number | null
          quantity?: number
          sales_price?: number
          supplier?: string | null
          supplier_article_no?: string | null
          unit?: string
          user_id?: string
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          job_id?: string
          notes?: string | null
          purchase_price?: number | null
          quantity?: number
          sales_price?: number
          supplier?: string | null
          supplier_article_no?: string | null
          unit?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_material_entries_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      service_report_counters: {
        Row: {
          last_seq: number
          month: number
          user_id: string
          year: number
        }
        ComputedFields: never
        Insert: {
          last_seq?: number
          month: number
          user_id: string
          year: number
        }
        Update: {
          last_seq?: number
          month?: number
          user_id?: string
          year?: number
        }
        Relationships: []
      }
      settings: {
        Row: {
          account_holder: string | null
          akonto_payment_days: number
          company_city: string | null
          company_email: string | null
          company_name: string
          company_phone: string | null
          company_street: string | null
          company_website: string | null
          company_zip: string | null
          currency: string
          default_hourly_rate: number
          default_material_markup: number
          default_technician: string
          estimate_small_material_pct: number
          estimate_tolerance: number
          estimate_vehicle_per_day: number
          iban: string | null
          invoice_payment_days: number
          offer_exclusions: NonNullable<Json>
          offer_valid_days: number
          service_hourly_rate: number
          small_material_allowance: number
          technician_city: string | null
          technician_email: string | null
          technician_phone: string | null
          technician_role: string
          technician_signature_path: string | null
          technician_street: string | null
          technician_zip: string | null
          travel_rate: number
          updated_at: string
          user_id: string
          vat_rate: number
          vehicle_fee: number
        }
        ComputedFields: never
        Insert: {
          account_holder?: string | null
          akonto_payment_days?: number
          company_city?: string | null
          company_email?: string | null
          company_name?: string
          company_phone?: string | null
          company_street?: string | null
          company_website?: string | null
          company_zip?: string | null
          currency?: string
          default_hourly_rate?: number
          default_material_markup?: number
          default_technician?: string
          estimate_small_material_pct?: number
          estimate_tolerance?: number
          estimate_vehicle_per_day?: number
          iban?: string | null
          invoice_payment_days?: number
          offer_exclusions?: NonNullable<Json>
          offer_valid_days?: number
          service_hourly_rate?: number
          small_material_allowance?: number
          technician_city?: string | null
          technician_email?: string | null
          technician_phone?: string | null
          technician_role?: string
          technician_signature_path?: string | null
          technician_street?: string | null
          technician_zip?: string | null
          travel_rate?: number
          updated_at?: string
          user_id: string
          vat_rate?: number
          vehicle_fee?: number
        }
        Update: {
          account_holder?: string | null
          akonto_payment_days?: number
          company_city?: string | null
          company_email?: string | null
          company_name?: string
          company_phone?: string | null
          company_street?: string | null
          company_website?: string | null
          company_zip?: string | null
          currency?: string
          default_hourly_rate?: number
          default_material_markup?: number
          default_technician?: string
          estimate_small_material_pct?: number
          estimate_tolerance?: number
          estimate_vehicle_per_day?: number
          iban?: string | null
          invoice_payment_days?: number
          offer_exclusions?: NonNullable<Json>
          offer_valid_days?: number
          service_hourly_rate?: number
          small_material_allowance?: number
          technician_city?: string | null
          technician_email?: string | null
          technician_phone?: string | null
          technician_role?: string
          technician_signature_path?: string | null
          technician_street?: string | null
          technician_zip?: string | null
          travel_rate?: number
          updated_at?: string
          user_id?: string
          vat_rate?: number
          vehicle_fee?: number
        }
        Relationships: []
      }
      supplier_invoice_items: {
        Row: {
          confidence: string | null
          created_at: string
          description: string
          discount: number | null
          id: string
          invoice_id: string
          manufacturer: string | null
          manufacturer_article_no: string | null
          match_kind: string | null
          matched_product_id: string | null
          net_total: number | null
          price_decision: string | null
          product_id: string | null
          quantity: number
          review_status: string
          sort_order: number
          supplier_article_no: string | null
          unit: string
          unit_price: number | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          confidence?: string | null
          created_at?: string
          description?: string
          discount?: number | null
          id?: string
          invoice_id: string
          manufacturer?: string | null
          manufacturer_article_no?: string | null
          match_kind?: string | null
          matched_product_id?: string | null
          net_total?: number | null
          price_decision?: string | null
          product_id?: string | null
          quantity?: number
          review_status?: string
          sort_order?: number
          supplier_article_no?: string | null
          unit?: string
          unit_price?: number | null
          user_id?: string
        }
        Update: {
          confidence?: string | null
          created_at?: string
          description?: string
          discount?: number | null
          id?: string
          invoice_id?: string
          manufacturer?: string | null
          manufacturer_article_no?: string | null
          match_kind?: string | null
          matched_product_id?: string | null
          net_total?: number | null
          price_decision?: string | null
          product_id?: string | null
          quantity?: number
          review_status?: string
          sort_order?: number
          supplier_article_no?: string | null
          unit?: string
          unit_price?: number | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "supplier_invoice_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "supplier_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_invoice_items_matched_product_id_fkey"
            columns: ["matched_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_invoice_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_invoices: {
        Row: {
          created_at: string
          currency: string
          extraction_confidence: string | null
          extraction_status: string
          file_name: string
          file_type: string
          gross_total: number | null
          id: string
          included_in_costs: boolean
          invoice_date: string | null
          invoice_number: string | null
          job_id: string
          net_total: number | null
          notes: string | null
          review_status: string
          storage_path: string
          supplier_name: string | null
          updated_at: string
          user_id: string
          vat_amount: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency?: string
          extraction_confidence?: string | null
          extraction_status?: string
          file_name?: string
          file_type?: string
          gross_total?: number | null
          id?: string
          included_in_costs?: boolean
          invoice_date?: string | null
          invoice_number?: string | null
          job_id: string
          net_total?: number | null
          notes?: string | null
          review_status?: string
          storage_path: string
          supplier_name?: string | null
          updated_at?: string
          user_id?: string
          vat_amount?: number | null
        }
        Update: {
          created_at?: string
          currency?: string
          extraction_confidence?: string | null
          extraction_status?: string
          file_name?: string
          file_type?: string
          gross_total?: number | null
          id?: string
          included_in_costs?: boolean
          invoice_date?: string | null
          invoice_number?: string | null
          job_id?: string
          net_total?: number | null
          notes?: string | null
          review_status?: string
          storage_path?: string
          supplier_name?: string | null
          updated_at?: string
          user_id?: string
          vat_amount?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "supplier_invoices_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_products: {
        Row: {
          availability: string | null
          category: string | null
          created_at: string
          delivery_date: string | null
          description: string | null
          gross_price: number | null
          id: string
          image_url: string | null
          last_updated: string
          manufacturer: string | null
          manufacturer_article_no: string | null
          name: string | null
          product_url: string | null
          purchase_price: number | null
          stock: number | null
          supplier_article_no: string | null
          supplier_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          availability?: string | null
          category?: string | null
          created_at?: string
          delivery_date?: string | null
          description?: string | null
          gross_price?: number | null
          id?: string
          image_url?: string | null
          last_updated?: string
          manufacturer?: string | null
          manufacturer_article_no?: string | null
          name?: string | null
          product_url?: string | null
          purchase_price?: number | null
          stock?: number | null
          supplier_article_no?: string | null
          supplier_id?: string | null
          user_id?: string
        }
        Update: {
          availability?: string | null
          category?: string | null
          created_at?: string
          delivery_date?: string | null
          description?: string | null
          gross_price?: number | null
          id?: string
          image_url?: string | null
          last_updated?: string
          manufacturer?: string | null
          manufacturer_article_no?: string | null
          name?: string | null
          product_url?: string | null
          purchase_price?: number | null
          stock?: number | null
          supplier_article_no?: string | null
          supplier_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "supplier_products_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_sessions: {
        Row: {
          created_at: string
          encrypted_payload: string
          expires_at: string | null
          id: string
          supplier_key: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          encrypted_payload: string
          expires_at?: string | null
          id?: string
          supplier_key: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          encrypted_payload?: string
          expires_at?: string | null
          id?: string
          supplier_key?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      suppliers: {
        Row: {
          connection_status: string
          created_at: string
          id: string
          name: string
          preferred: boolean
          priority: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          connection_status?: string
          created_at?: string
          id?: string
          name: string
          preferred?: boolean
          priority?: number
          user_id?: string
        }
        Update: {
          connection_status?: string
          created_at?: string
          id?: string
          name?: string
          preferred?: boolean
          priority?: number
          user_id?: string
        }
        Relationships: []
      }
      voice_notes: {
        Row: {
          analyzed_at: string | null
          created_at: string
          duration_seconds: number | null
          id: string
          job_id: string
          kind: string
          storage_path: string | null
          transcript: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          analyzed_at?: string | null
          created_at?: string
          duration_seconds?: number | null
          id?: string
          job_id: string
          kind?: string
          storage_path?: string | null
          transcript?: string | null
          updated_at?: string
          user_id?: string
        }
        Update: {
          analyzed_at?: string | null
          created_at?: string
          duration_seconds?: number | null
          id?: string
          job_id?: string
          kind?: string
          storage_path?: string | null
          transcript?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_notes_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      allocate_customer_invoice_number: {
        Args: { p_prefix: string; p_user_id: string; p_year: number }
        Returns: string
      }
      apply_supplier_invoice_match: {
        Args: { p_item_id: string; p_payload: Json }
        Returns: boolean
      }
      assign_service_report_number: {
        Args: { p_job_id: string }
        Returns: string
      }
      begin_save_operation: {
        Args: { p_job_id: string; p_kind: string; p_operation_id: string }
        Returns: boolean
      }
      cancel_customer_invoice: {
        Args: {
          p_credit_number: string
          p_invoice_id: string
          p_reason: string
          p_snapshot: Json
        }
        Returns: {
          akonto_deducted: number
          amount_due: number
          billing_address: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancels_invoice_id: string | null
          created_at: string
          due_date: string
          id: string
          invoice_date: string
          job_id: string
          kind: string
          lines: NonNullable<Json>
          net: number
          number: string
          paid_at: string | null
          pdf_path: string | null
          released_at: string | null
          rubric_texts: NonNullable<Json>
          sent_at: string | null
          snapshot: Json | null
          status: string
          terms_text: string | null
          title: string
          total: number
          user_id: string
          vat: number
          vat_rate: number
        }
        SetofOptions: {
          from: "*"
          to: "customer_invoices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      close_job_with_sent_invoice: {
        Args: { p_invoice_id: string }
        Returns: {
          appointment_at: string | null
          cancellation_reason: string | null
          cancelled_at: string | null
          city: string | null
          completed_at: string | null
          completion_notes: string | null
          created_at: string
          customer_id: string | null
          customer_request: string | null
          id: string
          internal_notes: string | null
          job_type: string
          lifecycle_status: string
          notes: string | null
          offer_discount_percent: number
          offer_exclusions: Json | null
          offer_pricing_mode: string
          offer_rubric_texts: NonNullable<Json>
          offer_text_rows: NonNullable<Json>
          problem_description: string | null
          report_content_hash: string | null
          report_created_at: string | null
          report_issued_at: string | null
          report_number: string | null
          report_pdf_history: string[]
          report_pdf_path: string | null
          signature_path: string | null
          status: string
          street: string | null
          title: string
          updated_at: string
          user_id: string
          work_confirmed: boolean
          zip: string | null
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      complete_invoice_pdf: {
        Args: { p_invoice_id: string; p_pdf_path: string }
        Returns: {
          akonto_deducted: number
          amount_due: number
          billing_address: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancels_invoice_id: string | null
          created_at: string
          due_date: string
          id: string
          invoice_date: string
          job_id: string
          kind: string
          lines: NonNullable<Json>
          net: number
          number: string
          paid_at: string | null
          pdf_path: string | null
          released_at: string | null
          rubric_texts: NonNullable<Json>
          sent_at: string | null
          snapshot: Json | null
          status: string
          terms_text: string | null
          title: string
          total: number
          user_id: string
          vat: number
          vat_rate: number
        }
        SetofOptions: {
          from: "*"
          to: "customer_invoices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      complete_offer_pdf: {
        Args: { p_pdf_path: string; p_quotation_id: string }
        Returns: {
          confirmed_at: string | null
          created_at: string
          id: string
          job_id: string | null
          pdf_issued_at: string | null
          pdf_path: string | null
          sent_at: string | null
          snapshot: Json | null
          status: string
          total: number | null
          user_id: string
          version: number | null
        }
        SetofOptions: {
          from: "*"
          to: "quotations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_customer_invoice: {
        Args: { p_job_id: string; p_operation_id: string; p_payload: Json }
        Returns: boolean
      }
      invoice_akonto_locked: {
        Args: {
          inv: Omit<
            Database["public"]["Tables"]["customer_invoices"]["Row"],
            Database["public"]["Tables"]["customer_invoices"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      invoice_pdf_ready: {
        Args: {
          inv: Omit<
            Database["public"]["Tables"]["customer_invoices"]["Row"],
            Database["public"]["Tables"]["customer_invoices"]["ComputedFields"]
          >
          path: string
        }
        Returns: boolean
      }
      issue_service_report_original: {
        Args: { p_content_hash: string; p_job_id: string; p_pdf_path: string }
        Returns: {
          appointment_at: string | null
          cancellation_reason: string | null
          cancelled_at: string | null
          city: string | null
          completed_at: string | null
          completion_notes: string | null
          created_at: string
          customer_id: string | null
          customer_request: string | null
          id: string
          internal_notes: string | null
          job_type: string
          lifecycle_status: string
          notes: string | null
          offer_discount_percent: number
          offer_exclusions: Json | null
          offer_pricing_mode: string
          offer_rubric_texts: NonNullable<Json>
          offer_text_rows: NonNullable<Json>
          problem_description: string | null
          report_content_hash: string | null
          report_created_at: string | null
          report_issued_at: string | null
          report_number: string | null
          report_pdf_history: string[]
          report_pdf_path: string | null
          signature_path: string | null
          status: string
          street: string | null
          title: string
          updated_at: string
          user_id: string
          work_confirmed: boolean
          zip: string | null
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      job_is_closed: {
        Args: {
          j: Omit<
            Database["public"]["Tables"]["jobs"]["Row"],
            Database["public"]["Tables"]["jobs"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      negate_invoice_lines: { Args: { lines: Json }; Returns: Json }
      offer_content: { Args: { p_snapshot: Json }; Returns: Json }
      offer_pdf_ready: {
        Args: {
          path: string
          q: Omit<
            Database["public"]["Tables"]["quotations"]["Row"],
            Database["public"]["Tables"]["quotations"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      release_customer_invoice: {
        Args: { p_invoice_id: string; p_pdf_path: string; p_snapshot: Json }
        Returns: {
          akonto_deducted: number
          amount_due: number
          billing_address: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancels_invoice_id: string | null
          created_at: string
          due_date: string
          id: string
          invoice_date: string
          job_id: string
          kind: string
          lines: NonNullable<Json>
          net: number
          number: string
          paid_at: string | null
          pdf_path: string | null
          released_at: string | null
          rubric_texts: NonNullable<Json>
          sent_at: string | null
          snapshot: Json | null
          status: string
          terms_text: string | null
          title: string
          total: number
          user_id: string
          vat: number
          vat_rate: number
        }
        SetofOptions: {
          from: "*"
          to: "customer_invoices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      release_offer: {
        Args: {
          p_action: string
          p_expected_version: number
          p_job_id: string
          p_quotation_id?: string
          p_snapshot?: Json
        }
        Returns: {
          confirmed_at: string | null
          created_at: string
          id: string
          job_id: string | null
          pdf_issued_at: string | null
          pdf_path: string | null
          sent_at: string | null
          snapshot: Json | null
          status: string
          total: number | null
          user_id: string
          version: number | null
        }
        SetofOptions: {
          from: "*"
          to: "quotations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reopen_job_after_send_correction: {
        Args: { p_job_id: string }
        Returns: undefined
      }
      report_pdf_ready: {
        Args: { p_job_id: string; p_user_id: string; path: string }
        Returns: boolean
      }
      save_cost_estimate: {
        Args: { p_job_id: string; p_operation_id: string; p_payload: Json }
        Returns: boolean
      }
      save_execution_entries: {
        Args: { p_job_id: string; p_operation_id: string; p_payload: Json }
        Returns: boolean
      }
      save_proposal_decisions: {
        Args: { p_job_id: string; p_operation_id: string; p_payload: Json }
        Returns: boolean
      }
      save_service_capture: {
        Args: { p_job_id: string; p_operation_id: string; p_payload: Json }
        Returns: boolean
      }
      save_supplier_invoice_extraction: {
        Args: {
          p_header: Json
          p_invoice_id: string
          p_items: Json
          p_operation_id: string
        }
        Returns: boolean
      }
      save_supplier_invoice_review: {
        Args: { p_invoice_id: string; p_operation_id: string; p_payload: Json }
        Returns: boolean
      }
      set_invoice_sent: {
        Args: { p_invoice_id: string; p_sent: boolean }
        Returns: {
          akonto_deducted: number
          amount_due: number
          billing_address: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancels_invoice_id: string | null
          created_at: string
          due_date: string
          id: string
          invoice_date: string
          job_id: string
          kind: string
          lines: NonNullable<Json>
          net: number
          number: string
          paid_at: string | null
          pdf_path: string | null
          released_at: string | null
          rubric_texts: NonNullable<Json>
          sent_at: string | null
          snapshot: Json | null
          status: string
          terms_text: string | null
          title: string
          total: number
          user_id: string
          vat: number
          vat_rate: number
        }
        SetofOptions: {
          from: "*"
          to: "customer_invoices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      set_offer_sent: {
        Args: { p_quotation_id: string; p_sent: boolean }
        Returns: {
          confirmed_at: string | null
          created_at: string
          id: string
          job_id: string | null
          pdf_issued_at: string | null
          pdf_path: string | null
          sent_at: string | null
          snapshot: Json | null
          status: string
          total: number | null
          user_id: string
          version: number | null
        }
        SetofOptions: {
          from: "*"
          to: "quotations"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      write_job_positions: {
        Args: {
          p_job_id: string
          p_only_source: boolean
          p_payload: Json
          p_source: string
        }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
