use kyponi_server::{config_dir, Server};
#[tokio::main]
async fn main() -> Result<(), String> {
    let port = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(19840);
    let app = Server::start(port, config_dir()).await?;
    println!("KY-Poni Studio http://127.0.0.1:{}/", app.port());
    app.auto_connect();
    let mut stop = app.shutdown_signal();
    tokio::select! {_=stop.changed()=>{},_=tokio::signal::ctrl_c()=>{}}
    Ok(())
}
