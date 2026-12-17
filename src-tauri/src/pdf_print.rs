#[cfg(target_os = "windows")]
mod imp {
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use tauri::ipc::Response;
    use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};
    use tokio::sync::oneshot;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
        COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
    };
    use webview2_com::{
        take_pwstr, NavigationCompletedEventHandler, PrintToPdfCompletedHandler,
    };
    use windows_core::{Interface, HSTRING, PWSTR};

    static JOB_COUNTER: AtomicU64 = AtomicU64::new(1);

    struct TempFilesGuard {
        html: PathBuf,
        pdf: PathBuf,
    }

    impl Drop for TempFilesGuard {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.html);
            let _ = fs::remove_file(&self.pdf);
        }
    }

    fn path_to_file_url(path: &PathBuf) -> String {
        let raw = path.to_string_lossy().replace('\\', "/");
        if raw.starts_with('/') {
            format!("file://{raw}")
        } else {
            format!("file:///{raw}")
        }
    }

    pub async fn render_html_to_pdf_native(
        app: AppHandle,
        html: String,
        page_size: String,
        orientation: String,
    ) -> Result<Response, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = JOB_COUNTER.fetch_add(1, Ordering::Relaxed);
        let job_id = format!("{nanos}_{seq}");

        let temp_dir = std::env::temp_dir();
        let html_file_name = format!("formata_print_{job_id}.html");
        let html_path = temp_dir.join(&html_file_name);
        let pdf_path = temp_dir.join(format!("formata_print_{job_id}.pdf"));

        let _guard = TempFilesGuard {
            html: html_path.clone(),
            pdf: pdf_path.clone(),
        };

        fs::write(&html_path, html.as_bytes())
            .map_err(|e| format!("Не удалось записать временный HTML для печати: {e}"))?;

        let file_url = path_to_file_url(&html_path);
        let blank_url: tauri::Url = "about:blank"
            .parse()
            .map_err(|e| format!("Некорректный служебный URL: {e}"))?;

        let window = WebviewWindowBuilder::new(
            &app,
            format!("pdf-printer-{job_id}"),
            WebviewUrl::External(blank_url),
        )
        .visible(false)
        .skip_taskbar(true)
        .inner_size(900.0, 1200.0)
        .build()
        .map_err(|e| format!("Не удалось создать скрытое окно печати: {e}"))?;

        let (tx, rx) = oneshot::channel::<Result<(), String>>();
        let tx_shared = Arc::new(Mutex::new(Some(tx)));
        let tx_err = Arc::clone(&tx_shared);

        let pdf_path_str = pdf_path.to_string_lossy().to_string();
        let started_print = Arc::new(AtomicBool::new(false));
        let is_letter = page_size.eq_ignore_ascii_case("LETTER");
        let is_landscape = orientation.eq_ignore_ascii_case("landscape");

        let attach_result = window.with_webview(move |wv| {
            let send_err = |msg: String| {
                if let Ok(mut guard) = tx_err.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(Err(msg));
                    }
                }
            };

            unsafe {
                let controller = wv.controller();
                let core = match controller.CoreWebView2() {
                    Ok(c) => c,
                    Err(e) => {
                        send_err(format!("CoreWebView2 недоступен: {e}"));
                        return;
                    }
                };
                let env = wv.environment();

                let tx_nav = Arc::clone(&tx_err);
                let started_flag = Arc::clone(&started_print);
                let target_marker = html_file_name.clone();
                let pdf_out_path = pdf_path_str.clone();

                let nav_handler = NavigationCompletedEventHandler::create(Box::new(
                    move |sender, _args| {
                        let Some(webview) = sender else {
                            return Ok(());
                        };
                        let mut src_pwstr = PWSTR::null();
                        if webview.Source(&mut src_pwstr).is_err() {
                            return Ok(());
                        }
                        let current_url = take_pwstr(src_pwstr);
                        if !current_url.contains(&target_marker) {
                            return Ok(());
                        }
                        if started_flag.swap(true, Ordering::SeqCst) {
                            return Ok(());
                        }

                        let finish_err = |msg: String| {
                            if let Ok(mut guard) = tx_nav.lock() {
                                if let Some(s) = guard.take() {
                                    let _ = s.send(Err(msg));
                                }
                            }
                        };

                        let webview7: ICoreWebView2_7 = match webview.cast() {
                            Ok(w) => w,
                            Err(e) => {
                                finish_err(format!("WebView2 PrintToPdf не поддерживается: {e}"));
                                return Ok(());
                            }
                        };
                        let env6: ICoreWebView2Environment6 = match env.cast() {
                            Ok(e6) => e6,
                            Err(e) => {
                                finish_err(format!("CreatePrintSettings недоступен: {e}"));
                                return Ok(());
                            }
                        };

                        let settings = match env6.CreatePrintSettings() {
                            Ok(s) => s,
                            Err(e) => {
                                finish_err(format!("Ошибка CreatePrintSettings: {e}"));
                                return Ok(());
                            }
                        };

                        let _ = settings.SetShouldPrintBackgrounds(true);
                        let _ = settings.SetShouldPrintHeaderAndFooter(false);
                        let _ = settings.SetOrientation(if is_landscape {
                            COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
                        } else {
                            COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
                        });

                        let (w_in, h_in) = if is_letter {
                            (8.5_f64, 11.0_f64)
                        } else {
                            (8.27_f64, 11.69_f64)
                        };
                        let _ = settings.SetPageWidth(w_in);
                        let _ = settings.SetPageHeight(h_in);
                        let _ = settings.SetMarginTop(0.55);
                        let _ = settings.SetMarginBottom(0.55);
                        let _ = settings.SetMarginLeft(0.55);
                        let _ = settings.SetMarginRight(0.55);

                        let tx_done = Arc::clone(&tx_nav);
                        let print_handler = PrintToPdfCompletedHandler::create(Box::new(
                            move |hr, is_successful| {
                                if let Ok(mut guard) = tx_done.lock() {
                                    if let Some(s) = guard.take() {
                                        if hr.is_ok() && is_successful {
                                            let _ = s.send(Ok(()));
                                        } else {
                                            let err_detail = hr
                                                .err()
                                                .map(|e| e.to_string())
                                                .unwrap_or_else(|| "неуспешный статус печати".to_string());
                                            let _ = s.send(Err(format!("PrintToPdf ошибка: {err_detail}")));
                                        }
                                    }
                                }
                                Ok(())
                            },
                        ));

                        if let Err(e) = webview7.PrintToPdf(
                            &HSTRING::from(&pdf_out_path),
                            &settings,
                            &print_handler,
                        ) {
                            finish_err(format!("Вызов PrintToPdf не удался: {e}"));
                        }

                        Ok(())
                    },
                ));

                let mut token = 0i64;
                if let Err(e) = core.add_NavigationCompleted(&nav_handler, &mut token) {
                    send_err(format!("Не удалось подписаться на навигацию WebView2: {e}"));
                    return;
                }

                if let Err(e) = core.Navigate(&HSTRING::from(&file_url)) {
                    send_err(format!("Не удалось загрузить HTML в окно печати: {e}"));
                }
            }
        });

        if let Err(e) = attach_result {
            let _ = window.destroy();
            return Err(format!("Ошибка доступа к WebView2 для печати: {e}"));
        }

        let wait_res = tokio::time::timeout(Duration::from_secs(30), rx).await;
        let _ = window.destroy();

        match wait_res {
            Ok(Ok(Ok(()))) => {
                let bytes = fs::read(&pdf_path)
                    .map_err(|e| format!("Не удалось прочитать сгенерированный PDF: {e}"))?;
                Ok(Response::new(bytes))
            }
            Ok(Ok(Err(e))) => Err(e),
            Ok(Err(_)) => Err("Канал печати PDF был неожиданно закрыт".to_string()),
            Err(_) => Err("Превышено время ожидания печати PDF (30 сек)".to_string()),
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use tauri::ipc::Response;
    use tauri::AppHandle;

    pub async fn render_html_to_pdf_native(
        _app: AppHandle,
        _html: String,
        _page_size: String,
        _orientation: String,
    ) -> Result<Response, String> {
        Err("NATIVE_PRINT_UNAVAILABLE".to_string())
    }
}

#[tauri::command]
pub async fn render_html_to_pdf_native(
    app: tauri::AppHandle,
    html: String,
    page_size: String,
    orientation: String,
) -> Result<tauri::ipc::Response, String> {
    imp::render_html_to_pdf_native(app, html, page_size, orientation).await
}
