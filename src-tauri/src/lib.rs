mod converter;
mod files;
mod pdf_print;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            files::inspect_files,
            files::read_file_bytes,
            files::write_converted_file,
            files::get_default_output_dir,
            files::save_converted_bytes,
            files::convert_image_file,
            files::prepare_image_for_pdf_cmd,
            files::open_output_file,
            files::resolve_local_asset_data_uri,
            files::reveal_in_folder,
            pdf_print::render_html_to_pdf_native,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Formata");
}
