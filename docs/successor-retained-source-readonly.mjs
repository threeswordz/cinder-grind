// Read-only retained source admission; no capture, restore, migration or process changes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const candidate='edac2c99ce023c9098f59a485e4a060efaca20f3', frozen='d517b88c9eff001fd829599eb638214896164f0f', applicationSha='3e35105edac7151aeca800c1175af736a99f6009';
const known=[
  {
    "name": "20260925190000_v0_1_a_company",
    "blob": "cf21c9f0835953736252452ef9e605fd4cee9f8f"
  },
  {
    "name": "20260925193000_v0_1_b_identity_security",
    "blob": "c58ac2cb670a03ab32068210ee5a473cc6c12670"
  },
  {
    "name": "20260925194500_v0_1_b_foundation_permissions",
    "blob": "71581df3b602ad8e704d6261b1cb8150b70e9317"
  },
  {
    "name": "20260925200000_v0_1_b_approval_integrity",
    "blob": "56865e296b216645a4f39f0559ecbe9693f00071"
  },
  {
    "name": "20260925203000_v0_1_c_admin_configuration",
    "blob": "068a02f32cc370334c40005433ac9479780cc442"
  },
  {
    "name": "20260926062000_v0_1_d_master_data",
    "blob": "de9c8c1f18ddb6e0ad63ec4d2c5e0a938bdac77a"
  },
  {
    "name": "20260926062500_v0_1_d_master_permissions",
    "blob": "99b06434de1ef40a9becbef9c4e6fb73627404bc"
  },
  {
    "name": "20260926063000_v0_1_d_sys_admin_master_permissions",
    "blob": "803ad9df5fe2ac739b6a41f48a43b86cf2bc2bd6"
  },
  {
    "name": "20260926070000_v0_1_e_projects",
    "blob": "85afdb634596df6841d0cedb7bf6d394d1f1ba89"
  },
  {
    "name": "20260926070500_v0_1_e_project_permissions",
    "blob": "a07ab2eea6d2a6a7e6ebb35976a08afce235d263"
  },
  {
    "name": "20260926071000_v0_1_e_sys_admin_project_permissions",
    "blob": "ff6be305f40029697366274efbe8f84472b65a30"
  },
  {
    "name": "20260926072000_v0_1_f_wbs_cost_codes",
    "blob": "d2e4699537631ac153befaed01d62dc2bdd5fe48"
  },
  {
    "name": "20260926072500_v0_1_f_wbs_permissions",
    "blob": "e025c7ca8003b2361b5c07e30d86dc83064729fa"
  },
  {
    "name": "20260926074000_v0_1_g_documents",
    "blob": "389497f89eb04a81a6a5060578aeb850ef11dd0b"
  },
  {
    "name": "20260926074500_v0_1_g_document_permissions",
    "blob": "1ad6b57860a320e28d0841d89066394cb053993c"
  },
  {
    "name": "20260926102500_v0_2_a_scheduling_data_model",
    "blob": "67c1cf271ce614f7559c138e4d913068cb0095f2"
  },
  {
    "name": "20260926103000_v0_2_a_scheduling_permissions",
    "blob": "9a5059a376f7f5f7be2e6b0e2c306f18dff020d9"
  },
  {
    "name": "20260926124000_v0_2_b_scheduling_engine_integrity",
    "blob": "a9371e2b4ef2d4465666a4957547192911a67600"
  },
  {
    "name": "20260926132000_v0_2_c_baselines_progress",
    "blob": "ee71c9030e8cfb99eefaca03c1e0ee791e500947"
  },
  {
    "name": "20260926132500_v0_2_c_permissions",
    "blob": "d9b369c6037f133922281a07be2e385e62b0c853"
  },
  {
    "name": "20260926135000_v0_2_c_baseline_snapshot_insert_guard",
    "blob": "d587089d9043f738469839d7aeead4aa6e239617"
  },
  {
    "name": "20260926144500_v0_2_e_site_execution",
    "blob": "d3db3888fbdb84c8a4faec1396ee310c7e293ba0"
  },
  {
    "name": "20260926144600_v0_2_e_site_permissions",
    "blob": "f9aed6200f64aef7ec0ac072ad03270a5ce3d84d"
  },
  {
    "name": "20260926162000_v0_2_f_equipment",
    "blob": "b7afed33f77e6888f50c81cf9627e6e9aa714bf7"
  },
  {
    "name": "20260926162100_v0_2_f_equipment_permissions",
    "blob": "86ad9b0db51307af01ebda133104a8452fb01d91"
  },
  {
    "name": "20260926170000_v0_2_g_document_target_integrity",
    "blob": "e57a4ff9860f37a0b711a5fe436aa00780bcd1ef"
  },
  {
    "name": "20260926170100_v0_2_g_reporting_permission",
    "blob": "a97daa9b05b18ef9f5ffef2e331f15728180c7b4"
  },
  {
    "name": "20260927103000_v0_3_a_boq_budget",
    "blob": "cd17742e7d20d51094596c8d158e8cdf75f52f6c"
  },
  {
    "name": "20260927103100_v0_3_a_budget_permissions",
    "blob": "92cbbdb8fa471d1fc5bd4936d0f5c8890978f858"
  },
  {
    "name": "20260927143000_v0_3_b_purchase_requests",
    "blob": "3dad38f7da18ef418860c945e6432b0d0311e722"
  },
  {
    "name": "20260927143100_v0_3_b_pr_permissions",
    "blob": "1088b320266fe111dff5c01ea232b303721d7264"
  },
  {
    "name": "20260927150000_v0_3_b_approval_cancel_actions",
    "blob": "a0398346fd77808a3fcfee80b770e63f3174d32e"
  },
  {
    "name": "20260927150000_v0_3_b_review_hardening",
    "blob": "46da228b346528ee1b481b118319800dd837c2bd"
  },
  {
    "name": "20260927154500_v0_3_b_sys_admin_pr_cancel_remediation",
    "blob": "500b61e44d0e0d5a915074db42d1205766411b54"
  },
  {
    "name": "20260927163000_v0_3_c_rfq_quotations",
    "blob": "b8b1f99134f02dedfd8f04c9badead550bcd64e3"
  },
  {
    "name": "20260927163100_v0_3_c_sourcing_permissions",
    "blob": "633f65e69776c9992a07d99037ab2dedc719b643"
  },
  {
    "name": "20260927184500_v0_3_d_purchase_orders",
    "blob": "9518df7487c08bff0c148d9e8f15ed856882116d"
  },
  {
    "name": "20260927184600_v0_3_d_po_permissions",
    "blob": "03cc1f8b157d35a567a2378018b8a8b166a8b6c0"
  },
  {
    "name": "20260927214000_v0_3_e_procurement_document_targets",
    "blob": "689021a03a6929f897f4fbe8b12d518c1f9eccab"
  },
  {
    "name": "20260927232000_v0_4_a_warehouses",
    "blob": "51ddb6aefe337845eeaf76c5f6340e685c34ecaf"
  },
  {
    "name": "20260927232100_v0_4_a_warehouse_permissions",
    "blob": "e8890d9629089be9ce7bfa96657e3febb6bfb9ed"
  },
  {
    "name": "20260928012000_v0_4_b_receipt_ledger",
    "blob": "6a6be536f01b6f00a0af1553c954d658d1bd37c8"
  },
  {
    "name": "20260928012100_v0_4_b_receipt_permissions",
    "blob": "65c0c41eee46d2cb5be8cb620195ef016b73caec"
  },
  {
    "name": "20260928055000_v0_4_c_stock_view_permission",
    "blob": "a1e9c740b1f91762d0d1d9346a900e2ddb80d356"
  },
  {
    "name": "20260928064000_v0_4_d_material_movements",
    "blob": "1776c308d49f2e38f56ba7fd16c717665a349913"
  },
  {
    "name": "20260928064100_v0_4_d_permissions",
    "blob": "009fa4fdf24714614b314436b3ad25191330eeb1"
  },
  {
    "name": "20260928122500_v0_4_e_stock_transfers",
    "blob": "ce6a504aa133df2280151352d4a613a1d4656fb9"
  },
  {
    "name": "20260928122600_v0_4_e_permissions",
    "blob": "9228c16d97fab23a026403d451cd2b9ae02dc6b1"
  },
  {
    "name": "20260928123000_v0_4_e_inventory_document_targets",
    "blob": "78a2f9a69b8150ee5445bb642504d5e55fd5203a"
  },
  {
    "name": "20260929033000_v0_5_a_subcontract_foundation",
    "blob": "45f15dc2de914e99057e1150c191ccafa48b1c2a"
  },
  {
    "name": "20260929033100_v0_5_a_subcontract_permissions",
    "blob": "16e6478fc8c36a60f5722202dc11ac45a1b2f1f1"
  },
  {
    "name": "20260929150000_v0_5_b_agreements_work_orders",
    "blob": "21c11f97856502c7aabfde7c0743d36b957368d1"
  },
  {
    "name": "20260929150100_v0_5_b_permissions",
    "blob": "e36e68f7f43fd9fc6a1e2cd6c634f7c9e57f6328"
  },
  {
    "name": "20260929153000_v0_5_b_action_replays",
    "blob": "b399c3f0e0a48e4341056ca70d0359502e332717"
  },
  {
    "name": "20260929154500_v0_5_b_decision_evidence",
    "blob": "611abc896afb345340b29360e4818fbcdd4cf5ba"
  },
  {
    "name": "20260930090000_v0_5_c_claims_assessments",
    "blob": "c1f52539e83f3eb4b68ee63e680caf938c9aede9"
  },
  {
    "name": "20260930090100_v0_5_c_permissions",
    "blob": "5915759ce32d286885cb875f26263bc485813743"
  },
  {
    "name": "20260930120000_v0_5_c_claim_line_insert_guard",
    "blob": "7bc9ba789637ac06f3e5fa3242e7f4a760242954"
  },
  {
    "name": "20260930123000_v0_5_c_claim_line_parent_lock",
    "blob": "2434913f6a4173ae6567c7d0b965f88958d272f7"
  },
  {
    "name": "20260930130000_v0_5_c_withdrawal_evidence_guard",
    "blob": "a8e8ec89979e00b4cca88b980a8becb6ab4a6209"
  },
  {
    "name": "20260930133000_v0_5_c_assessment_state_guards",
    "blob": "4339f7d83dd2830c3b47c466ad2e631d1ad6ec40"
  },
  {
    "name": "20260930140000_v0_5_c_claim_commit_consistency",
    "blob": "c6566fb58b3c1384921b311e0740427b47aa55a9"
  },
  {
    "name": "20260930143000_v0_5_c_rejected_replacement_evidence",
    "blob": "e1a57179d7b0f7cb3386c6b64add251964231e4c"
  },
  {
    "name": "20260930150000_v0_5_c_replacement_correction_evidence",
    "blob": "6f0a0a564aae120230dac89a681b6ba606435ca8"
  },
  {
    "name": "20260930153000_v0_5_c_replacement_period_lineage",
    "blob": "7ece9f2e9f8504816fc9ea7f6dd4bcb3fd8f2678"
  },
  {
    "name": "20260930160000_v0_5_c_replacement_lineage_trigger_coverage",
    "blob": "6c9955482c9b157270d7317846c533d89b2ba467"
  },
  {
    "name": "20260930163000_v0_5_c_unlinked_correction_assessment_amount_guards",
    "blob": "85800658beee032dfb7a736dc82811cbd3df2c83"
  },
  {
    "name": "20260930164500_v0_5_c_assessment_commit_amount_consistency",
    "blob": "4b0ee5330dbd8b5cdcdbae375040c0bb4563d8ae"
  },
  {
    "name": "20260930170000_v0_5_c_claim_period_pair_serialization",
    "blob": "ef7d9afe9734bde6281edd5a2f0f295d24682c65"
  },
  {
    "name": "20260930234000_v0_5_d_certification_foundation",
    "blob": "ee33396fcc9fb846876ca73fc00bdcba93ed50db"
  },
  {
    "name": "20260930234100_v0_5_d_permissions",
    "blob": "944c52f5405d59818bf0d530866a91b90a8505b0"
  },
  {
    "name": "20260930235500_v0_5_d_reversed_certification_claim_correction",
    "blob": "0a5a1bb257f31b533a4356bb152eb9d64896f210"
  },
  {
    "name": "20261001001000_v0_5_d_certification_integrity",
    "blob": "17f4b579491507120cd93529fa3f5f675bc776d9"
  },
  {
    "name": "20261001002500_v0_5_d_certification_integrity_name_resolution",
    "blob": "3858c9b5f443e941e03610cd702df114672ee04e"
  },
  {
    "name": "20261001012000_v0_5_d_approval_instance_reciprocity",
    "blob": "dfb8fa3dd56fb9c842a190d963d73616d42bb532"
  },
  {
    "name": "20261001030000_v0_5_e_variation_foundation",
    "blob": "c9b6ae926f0472cbd6f6453ee7dc05b146169b86"
  },
  {
    "name": "20261001031000_v0_5_e_current_ceiling_integration",
    "blob": "61b7d85ea8f51e7adde1d96f5a82c62858fed897"
  },
  {
    "name": "20261001032000_v0_5_e_variation_consistency_fix",
    "blob": "1c17f2fe2c51692c52b2fee466e60176f4e1d26c"
  },
  {
    "name": "20261001190000_v0_6_a_supplier_invoice",
    "blob": "61b1a273a0f20ad4aba7f4a1dba29db1c7954f09"
  },
  {
    "name": "20261001195500_v0_6_a_supplier_invoice_review_hardening",
    "blob": "cb7aa4b0efc8c8bfabf136935b56e47634305947"
  },
  {
    "name": "20261002060000_v0_6_b_client_invoice",
    "blob": "66abbdbef3b2d4d7e465245faa530a12231a0f07"
  },
  {
    "name": "20261002062000_v0_6_b_client_invoice_review_hardening",
    "blob": "cfea8ac9bcb66de885c43a083f7158d21a78ea61"
  },
  {
    "name": "20261002064000_v0_6_b_client_invoice_line_reparent_guard",
    "blob": "b23d6e45e26b0e7dd9e41e352d01dd2095f41545"
  },
  {
    "name": "20261002065000_v0_6_b_client_invoice_number_period_guard",
    "blob": "e1b3dbda002a115a8b7703b054673454a769f32d"
  },
  {
    "name": "20261002070000_v0_6_b_client_invoice_sequence_normalization",
    "blob": "a51578747a30a7452be88445a4a61f4b3d80821c"
  },
  {
    "name": "20261002071000_v0_6_b_client_invoice_date_order_guard",
    "blob": "d4add1a599f88e643bc6862ab108f419119a638a"
  },
  {
    "name": "20261002073000_v0_6_b_client_invoice_line_parent_lock",
    "blob": "c0026e59f9b664a177a5b74f2cea52cebfacbf9d"
  },
  {
    "name": "20261002075000_v0_6_b_client_invoice_approval_link_guard",
    "blob": "a6ebfb60f17f044bbaac8e5dfc8881274cff00fb"
  },
  {
    "name": "20261002081000_v0_6_b_client_invoice_initial_state_guard",
    "blob": "b666ce316956d45b2e8379dae979ab8c7a94fff3"
  },
  {
    "name": "20261002083000_v0_6_b_client_invoice_approval_evidence_guard",
    "blob": "db3c4aecb200930118b70e3e7b754aca23d12822"
  },
  {
    "name": "20261002085000_v0_6_b_client_invoice_approval_action_serialization",
    "blob": "81ace1a20c9f405e6b56e10c215cbc6a9f53a188"
  },
  {
    "name": "20261002092000_v0_6_b_client_invoice_approval_permission_scope_guard",
    "blob": "a0bd13723c5daa098fed1cdaca636471d916ba1c"
  },
  {
    "name": "20261002094000_v0_6_b_client_invoice_decision_evidence_binding",
    "blob": "d87bc1046e853428cd982fc24cabd6ab4e067974"
  },
  {
    "name": "20261002114500_v0_6_b_client_invoice_decision_serialization_order",
    "blob": "f2f62dd5b3329b6c40efcb8ba2d2a85ab163871e"
  },
  {
    "name": "20261002211000_v0_6_b_client_invoice_rejection_reason_evidence",
    "blob": "53daeaf5534ea198a66182fdd4f739fb9e546c31"
  },
  {
    "name": "20261002213000_v0_6_b_client_invoice_decision_timestamp_order",
    "blob": "71c82cdde7ec7b9b01e5c63175df1935169458c2"
  },
  {
    "name": "20261002214500_v0_6_b_client_invoice_decision_timestamp_precision",
    "blob": "28eb1e5932b60f3e79c5200bd68e0483e25821f4"
  },
  {
    "name": "20261002223000_v0_6_c_payments_allocations",
    "blob": "75108ba538e52b865c6249a2483063b40ab9514b"
  },
  {
    "name": "20261002232000_v0_6_c_payment_history_immutability",
    "blob": "7621f36f5b66414dd2f1a8e41987d234879e6dc8"
  },
  {
    "name": "20261003002000_v0_6_c_payment_approval_evidence_guard",
    "blob": "89c15b33831c2e67f3a2624259dbf8901ac4c0a8"
  },
  {
    "name": "20261003005000_v0_6_c_cancelled_payment_approval_history",
    "blob": "eb75747804a420dcbaaa2acdd62ad8cd27ff34a5"
  },
  {
    "name": "20261003013000_v0_6_d_retention_ledger",
    "blob": "55f74077e0ef11ef5e9927dbc81b89595cbf3fb3"
  },
  {
    "name": "20261003021500_v0_6_d_finance_subcontract_document_targets",
    "blob": "6751ea07cc912ab3177ee9a411f9cc82a4c9e093"
  },
  {
    "name": "20261003030000_v0_6_d_historical_retention_reversal",
    "blob": "f5b3f8c4980329c2e6edd89a6cc5755a571d4b5f"
  },
  {
    "name": "20261003070500_v0_7_a_cost_control_view_permission",
    "blob": "44c5e9559f297fa4991d56c12291ec70005ecfc4"
  },
  {
    "name": "20261003083000_v0_7_a_source_currency_provenance",
    "blob": "3f7e3f3fb467a73e2e02a0d7ce37ef99c55610d0"
  },
  {
    "name": "20261003100500_v0_7_b_direct_cost_posting",
    "blob": "543ecd951290e56ee14fdd7012d6d28e5fb6c75b"
  },
  {
    "name": "20261003104000_v0_7_b_direct_cost_scope_guard_fix",
    "blob": "a93898bdfb01cb295cf05143d1d9ab8b38337f1f"
  },
  {
    "name": "20261003111500_v0_7_b_review_hardening",
    "blob": "74deb107bd5a8498aab6aec3f80cc83d2ec94ae1"
  },
  {
    "name": "20261003115000_v0_7_b_approval_history_immutability",
    "blob": "e3ad4f2600cfe192af9d159a308b273b87db815f"
  },
  {
    "name": "20261003131500_v0_7_b_terminal_approval_evidence_guard",
    "blob": "9968f17308d9f615b7c7e32a326807941b51ec22"
  },
  {
    "name": "20261003133500_v0_7_b_terminal_actor_guard_fix",
    "blob": "2ad0305f40cb28b6fe7747fa9264bc412684d657"
  },
  {
    "name": "20261003140000_v0_7_b_sequence_currency_hardening",
    "blob": "8e1f718fbc7187e98b5464bc89b7741b238c9ca5"
  },
  {
    "name": "20261003143000_v0_7_b_approval_action_concurrency_lock",
    "blob": "163b33546bb77a57db5e86368f17fc476bebf793"
  },
  {
    "name": "20261003145500_v0_7_b_serialized_decision_evidence",
    "blob": "1ba1741bfd9a0ba4168c5955a10422632ccfae81"
  },
  {
    "name": "20261003160000_v0_7_c_cost_forecast",
    "blob": "04fba3ea0651722e0238e726905cbbf2f5cbd8ce"
  },
  {
    "name": "20261003161500_v0_7_c_forecast_permissions",
    "blob": "900562da9f568fd54cac7aa2f414bbf4f084cfef"
  },
  {
    "name": "20261003174000_v0_7_c_forecast_line_parent_immutability",
    "blob": "a0347783ee20cff74659a63ac93e4d6c529e5742"
  },
  {
    "name": "20261003185000_v0_7_d_project_variation",
    "blob": "154949a88d6415c5de4a4164bdf2eeea91cc31b8"
  },
  {
    "name": "20261003193000_v0_7_d_project_variation_evidence_hardening",
    "blob": "535572001ef359d91d1ab5eb4999f0f609b64230"
  },
  {
    "name": "20261003194500_v0_7_d_project_variation_approval_hardening",
    "blob": "6c2182c72b0e99fc3fc9b8b2535f187ed1eee147"
  },
  {
    "name": "20261003202000_v0_7_d_project_variation_terminal_evidence",
    "blob": "2e5d7e7ce780f99a65744f3c9249769f691aace7"
  },
  {
    "name": "20261004090500_v0_8_a_management_permissions",
    "blob": "6cf8ed901edf2d69562c15590d74fcdf80453012"
  },
  {
    "name": "20261009234500_v1_0_c_security_rate_limit",
    "blob": "ec782152c058e333b0f844fece5d9d56b54bbcef"
  },
  {
    "name": "20261022183000_v1_1_e2_supplier_invoice_source_currency_guard",
    "blob": "1882848e0e92f7f8f88cfe090023c18933ca79da"
  },
  {
    "name": "20261025110000_v1_2_monetary_provenance_foundation",
    "blob": "50529753ed350a5eac118d6150fb4d4f89db7e95"
  },
  {
    "name": "20261025120000_v1_2_thb_monetary_policy",
    "blob": "d2d9f8fb79921d83a45b3a6271ab8e5293bf6930"
  },
  {
    "name": "20261028140000_v1_3_customer_boq_versions",
    "blob": "169ada2855d078de3276ad26cda5cd0b48f89563"
  },
  {
    "name": "20261029010000_v1_3_boq_permission_catalog",
    "blob": "386cd1dd2486d1bf34893677093b23f4327175ab"
  },
  {
    "name": "20261029020000_v1_3_boq_document_targets",
    "blob": "b668d4bfa238c25ce52f7f9f892241e79c4b555a"
  },
  {
    "name": "20261029030000_v1_3_project_summary_permission",
    "blob": "0e7f8cb54da9240e1629bc020a7aa4d217beb4fd"
  },
  {
    "name": "20261029140000_hr1_a_employee_access",
    "blob": "4ae554c3a6564b1d02fcf78349aed2a18ffb9067"
  },
  {
    "name": "20261030160000_hr1_a_document_custody",
    "blob": "ea83a96f72a24138d791123890b56d54986deccd"
  },
  {
    "name": "20261031163000_op_stock_count_01",
    "blob": "9cb7d57913c83044490231633cf9584986198f25"
  },
  {
    "name": "20261101180000_op_stock_count_aba_snapshot_guard",
    "blob": "346d30bfb72ae43eb8d7855b3acb3830c3ee95cf"
  },
  {
    "name": "20261102080000_op_material_request_01",
    "blob": "87e7b68bdfcfe3a248f28f3f0e275288ef2e7346"
  },
  {
    "name": "20261102140000_op_material_plan_01_a",
    "blob": "56bf9908f71ecaba624d2d296f38f24b77fd1be6"
  },
  {
    "name": "20261103010000_material_plan_warehouse_scope",
    "blob": "64146aa30c63f550c5b1c1b1854336837234b7c9"
  },
  {
    "name": "20261103080000_material_plan_issue_controls",
    "blob": "8ddf06775787c4ad3545b1bfcccb91202b56bfae"
  },
  {
    "name": "20261114140000_fm03_site_issue_lifecycle",
    "blob": "53fd268da44faaead6c1866ef38588fc8f914ef6"
  },
  {
    "name": "20261115130000_receiving_custody",
    "blob": "ae4a0df9661a8e238bb219329d62150da4d9a13b"
  },
  {
    "name": "20261117001000_transfer_dispatch_receipt",
    "blob": "9416c08c5db27b27707c704223faa3b1759c7fc6"
  },
  {
    "name": "20261117002000_transfer_custody_guards",
    "blob": "41810fc02ea1933cd5d08bf6c152d8e568a72bed"
  },
  {
    "name": "20261117003000_transfer_receipt_commit_binding",
    "blob": "ff0f04fa11f980f74d3fbdea8c4bf4f07e6f7260"
  },
  {
    "name": "20261117004000_transfer_live_warehouse_scope",
    "blob": "981f61ed5cfe9709b7ee4c344b7d3da6c94da6da"
  },
  {
    "name": "20261117005000_transfer_warehouse_scope_lock",
    "blob": "6b83ceac5f771bc981ace9558aff1a2716336803"
  },
  {
    "name": "20261117101500_subcontract_physical_acceptance",
    "blob": "9c05733ffb16e8be46dca2aaf6f0874549ba7cef"
  },
  {
    "name": "20261117102500_subcontract_physical_evidence_guards",
    "blob": "ab70c11e2724546f795e9e3d5e361034f553cbc3"
  },
  {
    "name": "20261117103500_subcontract_physical_source_qualification",
    "blob": "226df22323b328915e3f7e421e80b53c2a56cb56"
  },
  {
    "name": "20261117104500_subcontract_physical_allocation_binding",
    "blob": "dca9e1d95592fc033fc0ef58f6fbc273a3bea1d7"
  },
  {
    "name": "20261117105500_subcontract_physical_policy_lock_scope",
    "blob": "e166531d6b361591ad3d429e0dd5eea23d268c1c"
  },
  {
    "name": "20261117110500_subcontract_physical_evidence_serialization",
    "blob": "8143e075eda45ff3456d831a8d818f144e63c9ed"
  },
  {
    "name": "20261117111500_subcontract_physical_evidence_lock_qualification",
    "blob": "5be7bc35527a323e75023bcb2fea86929faf7d80"
  },
  {
    "name": "20261117112500_subcontract_physical_current_line_binding",
    "blob": "ae303ea51baa78a5e2845053488845dc98c429c9"
  },
  {
    "name": "20261117113500_subcontract_physical_unit_precision",
    "blob": "ec5e64809aa9120598ced25aa2302b6ceaed94f3"
  },
  {
    "name": "20261117114500_subcontract_physical_rework_source_serialization",
    "blob": "1c3bf9a1dd519b61e5221cccb5ff96b01da7e47d"
  },
  {
    "name": "20261118130000_material_uom_definitions",
    "blob": "bdd10f66a5c2ea560bceeae25f57c7eafadf96cf"
  },
  {
    "name": "20261118131000_material_uom_definition_guards",
    "blob": "f31b5a062c5ad66ca7bc0d3f44ec9aaaa1d57dd9"
  },
  {
    "name": "20261118132000_material_uom_reference_pins",
    "blob": "d1ca6e18fda6cbee248940c0824e35e24dcff54b"
  },
  {
    "name": "20261119140600_material_uom_effect_pins",
    "blob": "a0819bd4c600791689732ce5c7e223475845485f"
  },
  {
    "name": "20261120221000_material_uom_plan_frozen_usage",
    "blob": "a86fa82a70039c4200f8d8a8243d526577153aea"
  },
  {
    "name": "20261120224000_material_uom_request_source",
    "blob": "5fb64814bed03670c057494e510d106ea7ccef6e"
  },
  {
    "name": "20261120230000_material_uom_plan_issue_authority",
    "blob": "71b9cea4162bc5d1927204396f048c6bd38fd1e6"
  },
  {
    "name": "20261121013000_material_uom_reserved_plan_issue",
    "blob": "a9b287a14bd6a3569a1dccb770cde936c9755c39"
  },
  {
    "name": "20261121014500_material_uom_mixed_plan_source",
    "blob": "9b9cd4593c47b8e7c35fd0d63e6538028d82fdec"
  },
  {
    "name": "20261121170000_dec054_cost_boq_self_approval_permission",
    "blob": "f89a6eb79597205849d6b8ead5984432dab8d201"
  },
  {
    "name": "20261122140000_fm02_weighted_project_progress",
    "blob": "337a096c498bd77364d8ae013e39f003fdac0c2c"
  },
  {
    "name": "20261123143000_pm02_partial_pr_line_review",
    "blob": "c7e904fea47fab743cb6af684fc55cb0363a4c85"
  },
  {
    "name": "20261123163500_pm02_review_trigger_scope",
    "blob": "160d8c0debca75269b4a0f0497c8fdfc74378773"
  },
  {
    "name": "20261123181000_pur04_po_commercial_header",
    "blob": "072293acec77a8a9c911dc78d1b0a39175820412"
  },
  {
    "name": "20261123185000_pur01_quote_exception_reason",
    "blob": "7825f4546a427a1bbe2afc793daac258ae5de08c"
  },
  {
    "name": "20261123190000_pur12_po_partner_short_names",
    "blob": "2342d5f965adaefa97fc72c3ee862c92c696f041"
  },
  {
    "name": "20261123201500_pur07_po_manual_dispatch_events",
    "blob": "82faa9d33f3573c6a332dec4b20047bfb5b42502"
  },
  {
    "name": "20261124023000_ss11_equipment_custody",
    "blob": "ce16f51eae3d597de431d5b890b70fc17fc63944"
  },
  {
    "name": "20261124221500_jai_asset_register",
    "blob": "8d730d5aebf75d98b9e47fd502a69242e951e56e"
  },
  {
    "name": "20261125103100_ss11_thailand_custody_db_date",
    "blob": "738aa01e59d883ae4a6165bedc08e221ce340cc1"
  },
  {
    "name": "20261126210000_po_commercial_history_guard",
    "blob": "eded26ceeb8e65086e353956b02f1fb6a7d39a36"
  },
  {
    "name": "20261127041000_ss16_movement_correction_request",
    "blob": "15c5c008c89319fff63b2693dd74643672260b79"
  },
  {
    "name": "20261127050000_ss16_unposted_cancellation_pin",
    "blob": "ddaa18ba825224109678f57a980aa2cba176f748"
  },
  {
    "name": "20261127060000_ss16_controlled_submitted_cancellation",
    "blob": "78e06c3b3ab90dc1b63657f83436bd837a39c868"
  },
  {
    "name": "20261127070000_ss16_terminal_controlled_cancellation",
    "blob": "c48243e098aa21fe1f6177adf277927249f77263"
  },
  {
    "name": "20261127080000_ss16_plan_cancel_decision_proof",
    "blob": "05dd43ce8d6961ec0a8bb0ba25d9d07288148ebe"
  },
  {
    "name": "20261127150000_ss16_reciprocal_decision_integrity",
    "blob": "11142cdbee00034f8b27bfd4eb9d099cb10f85cf"
  },
  {
    "name": "20261127160000_ss16_terminal_outcome_ledger_proof",
    "blob": "e53dc8f7ad59fbd4cebf716a77366d91db311f9d"
  },
  {
    "name": "20261129050000_hr02_attendance_foundation",
    "blob": "a163ccc7ce292829b6ee3c5ac5daf483c8f15332"
  },
  {
    "name": "20261129060000_acc01_gl_foundation",
    "blob": "d5290371b6b82594509ad140b622c2ae7c4b84f3"
  },
  {
    "name": "20261129070000_hr03_request_foundation",
    "blob": "004646d5ef8a5d2a2d6286de77e5d5e320a9c7aa"
  },
  {
    "name": "20261129071000_hr03_return_resubmission",
    "blob": "59661e5dae1460e6fe3562e9876a62378c1936e2"
  },
  {
    "name": "20261129080000_acc01_draft_snapshots",
    "blob": "8d476063b4e2cf87ef83c47ba0238db798382b94"
  },
  {
    "name": "20261129090000_acc01_synthetic_mapping_registry",
    "blob": "21de33917d91192cbfd8e1926e5e65263c523816"
  },
  {
    "name": "20261129100000_hr03_actual_overtime_evidence",
    "blob": "377e38eec8a5432c295e5748bf767402a2d41a75"
  }
];
const sha=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');
const git=(cwd,args)=>execFileSync('git',args,{cwd,stdio:['ignore','pipe','pipe'],maxBuffer:32*1024*1024});
const must=(ok,code)=>{if(!ok)throw Error(code);};
let ctx,phase='INPUT';
try{
 const [appArg,checkoutArg]=process.argv.slice(2);
 must(process.platform==='darwin'&&process.getuid()>0&&process.versions.node==='24.21.0'&&!!appArg&&!!checkoutArg,'MAC_NODE_OR_ARGUMENTS');
 const application=resolve(appArg),checkout=resolve(checkoutArg);
 must(application!==checkout,'CHECKOUT_ALIAS');
 phase='SOURCE_PINS';
 for(const [cwd,pin] of [[application,applicationSha],[checkout,candidate]]){
   must(git(cwd,['rev-parse','HEAD']).toString().trim()===pin,'HEAD');
   must(git(cwd,['status','--porcelain','--untracked-files=normal']).length===0,'DIRTY_CHECKOUT');
 }
 const pathFor=n=>'apps/api/prisma/migrations/'+n+'/migration.sql';
 const list=(cwd,ref)=>git(cwd,['ls-tree','-r','--name-only',ref,'apps/api/prisma/migrations']).toString().trim().split('\n').filter(p=>p.endsWith('/migration.sql')).sort();
 const paths=known.map(x=>pathFor(x.name)).sort(),previous=known.slice(0,184).map(x=>pathFor(x.name)).sort();
 assert.deepEqual(list(checkout,candidate),paths);
 assert.deepEqual(list(checkout,frozen),previous);
 assert.deepEqual(list(application,applicationSha),previous);
 const pins=known.map(({name,blob},i)=>{
   const path=pathFor(name),bytes=git(checkout,['show',candidate+':'+path]);
   must(sha(Buffer.concat([Buffer.from('blob '+bytes.length+'\0'),bytes]),'sha1')===blob,'BLOB');
   if(i<184){
     assert.deepEqual(git(checkout,['show',frozen+':'+path]),bytes);
     assert.deepEqual(git(application,['show',applicationSha+':'+path]),bytes);
   }
   return {name,checksum:sha(bytes)};
 });
 phase='SOURCE_OBSERVATION';
 const {createM7NativeCaptureContext}=await import(pathToFileURL(join(checkout,'deploy/uat/m7-source-capture-adapter.mjs')).href);
 ctx=await createM7NativeCaptureContext({application});
 const first=await ctx.observe();
 phase='APPLIED_HISTORY';
 const applied=await ctx.db.$transaction(async tx=>{
   await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
   const rows=await tx.$queryRawUnsafe('SELECT migration_name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM "_prisma_migrations" ORDER BY migration_name');
   must(rows.length===184&&rows.every(r=>r.finished&&!r.rolled_back),'HISTORY_STATE');
   return rows.map(r=>({name:r.migration_name,checksum:r.checksum}));
 },{isolationLevel:'RepeatableRead',timeout:30000});
 assert.deepEqual(applied,pins.slice(0,184));
 phase='SOURCE_RECHECK';
 const last=await ctx.observe();
 assert.deepEqual(last,first);
 must(first.sourcePreserved&&first.quiescent,'SOURCE_DRIFT');
 // Never emit paths, configuration, IDs, key material, row data or document inventory.
 const receipt={status:'SUCCESSOR_RETAINED_SOURCE_READONLY_PASS',candidate,frozen,applicationSha,appliedMigrations:184,pendingForwardMigrations:7,sourceRowsSha256:first.rowsSha,sourceSchemaSha256:first.schemaSha,sourceStorageIdentitySha256:first.storageIdentitySha256,migrationHistorySha256:sha(JSON.stringify(applied)),forwardMigrationPinsSha256:sha(JSON.stringify(pins.slice(184))),sourcePreserved:true,quiescent:true,actualCaptureVerified:false,actualUpgradeVerified:false,actualRestoreVerified:false,productionAuthorized:false};
 await ctx.close();ctx=null;
 console.log(JSON.stringify(receipt));
}catch(e){
 if(ctx)await ctx.close().catch(()=>{});
 console.log(JSON.stringify({status:'SUCCESSOR_RETAINED_SOURCE_READONLY_BLOCKED',phase,sourceMutationAuthorized:false,productionAuthorized:false,automaticRetryAllowed:false}));
 process.exitCode=1;
}
