"""Data loading, preprocessing, splitting, and regression model training.

This script loads `data/travel_matrix.csv`, removes self-loops and
reverse-direction duplicate pairs, verifies data integrity, splits the
data into train/test sets, and trains Linear Regression and Random Forest
Regression models to predict `travel_min` from `distance_km`.
"""

import sys
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import train_test_split

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))
from optimization_engine.env_config import get_env_str


def get_dataset_path() -> Path:
    """Build the path to `data/travel_matrix.csv` from combined `.env` or relative to repo root."""
    configured = get_env_str("ML_DATASET_PATH", "data/travel_matrix.csv")
    p = Path(configured)
    return p if p.is_absolute() else (_REPO_ROOT / p)


def load_travel_matrix(csv_path: Path) -> pd.DataFrame:
    """Load travel_matrix.csv into a Pandas DataFrame and report basic info."""
    if not csv_path.exists():
        raise FileNotFoundError(f"Dataset not found at: {csv_path}")

    df = pd.read_csv(csv_path)
    rows, cols = df.shape
    print(f"Dataset path: {csv_path}")
    print(f"Original dataset shape: {rows:,} rows x {cols} columns")

    # Check every column for missing (NaN/null) values before cleaning.
    missing_counts = df.isna().sum()
    print("\nMissing values per column:")
    for col, count in missing_counts.items():
        print(f"  - {col}: {count}")

    if missing_counts.any():
        before = len(df)
        df = df.dropna(subset=["from_stop", "to_stop", "distance_km", "travel_min"]).copy()
        print(f"Dropped {before - len(df):,} rows with missing values. Remaining: {len(df):,}")
    else:
        print("No missing values found.")

    return df


def preprocess_travel_matrix(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame, pd.Series]:
    """Clean self-loops and symmetric duplicates, then separate X and y."""
    # Step 1: Remove self-loops where a stop connects to itself (A -> A).
    # In delivery routing, a vehicle does not travel between identical stops,
    # and all self-loops have distance_km = 0 and travel_min = 0.
    is_self_loop = df["from_stop"] == df["to_stop"]
    df_no_loops = df.loc[~is_self_loop].copy()
    print(
        f"\nAfter removing self-loops (from_stop == to_stop): "
        f"{len(df_no_loops):,} rows (removed {int(is_self_loop.sum()):,})"
    )

    # Step 2: Remove reverse-direction duplicates (treat A -> B and B -> A as the same pair).
    # If both directions exist in train and test sets, the model sees identical pairs
    # during evaluation, causing data leakage and overly optimistic metrics.
    # Sorting each pair alphabetically into (pair_a, pair_b) creates a reliable
    # canonical key for each unordered pair without string-concatenation collisions.
    from_vals = df_no_loops["from_stop"].to_numpy()
    to_vals = df_no_loops["to_stop"].to_numpy()
    df_no_loops["_pair_a"] = np.minimum(from_vals, to_vals)
    df_no_loops["_pair_b"] = np.maximum(from_vals, to_vals)

    before_dedup = len(df_no_loops)
    df_clean = df_no_loops.drop_duplicates(subset=["_pair_a", "_pair_b"], keep="first").copy()
    print(
        f"After removing reverse-direction duplicates: "
        f"{len(df_clean):,} rows (removed {before_dedup - len(df_clean):,})"
    )

    # Step 3: Verify that no self-loops or duplicate unordered pairs remain.
    remaining_self_loops = int((df_clean["from_stop"] == df_clean["to_stop"]).sum())
    remaining_dup_pairs = int(df_clean.duplicated(subset=["_pair_a", "_pair_b"]).sum())
    print("\nIntegrity verification on cleaned data:")
    print(f"  - Remaining self-loops: {remaining_self_loops}")
    print(f"  - Remaining duplicate unordered pairs: {remaining_dup_pairs}")
    assert remaining_self_loops == 0, "Self-loops still exist after cleaning!"
    assert remaining_dup_pairs == 0, "Duplicate unordered pairs still exist after cleaning!"

    # Drop temporary helper columns used for deduplication.
    df_clean = df_clean.drop(columns=["_pair_a", "_pair_b"])

    # Step 4: Keep only `distance_km` as the ML input feature and `travel_min` as the target.
    # Stop IDs (`from_stop`, `to_stop`) are join keys, not predictive features.
    cleaned_ml_df = df_clean[["distance_km", "travel_min"]].reset_index(drop=True)
    X = cleaned_ml_df[["distance_km"]]  # 2D DataFrame expected by Scikit-learn
    y = cleaned_ml_df["travel_min"]     # 1D Series target vector

    return cleaned_ml_df, X, y


def main() -> None:
    dataset_path = get_dataset_path()
    raw_df = load_travel_matrix(dataset_path)
    cleaned_ml_df, X, y = preprocess_travel_matrix(raw_df)

    print(f"\nFinal ML feature matrix X shape: {X.shape}")
    print(f"Final ML target vector y shape: {y.shape}")
    print("\nFirst 5 rows of the cleaned dataset:")
    print(cleaned_ml_df.head(5).to_string(index=False))

    # Split the cleaned dataset into 80% training data and 20% testing data.
    # random_state=42 ensures we get the exact same split every time we run the script.
    # Keeping a separate test set lets us evaluate the model on unseen stop pairs later.
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, random_state=42
    )

    train_count = len(X_train)
    test_count = len(X_test)
    total_split_count = train_count + test_count

    print("\nTrain-test split summary (80% train / 20% test):")
    print(f"  - X_train shape: {X_train.shape}")
    print(f"  - X_test shape:  {X_test.shape}")
    print(f"  - y_train shape: {y_train.shape}")
    print(f"  - y_test shape:  {y_test.shape}")
    print(f"  - Total training records: {train_count:,}")
    print(f"  - Total testing records:  {test_count:,}")
    print(f"  - Combined split records: {total_split_count:,} (original cleaned dataset: {len(X):,})")

    # Validate that no records were lost or duplicated during the split.
    assert total_split_count == len(X), (
        f"Split count mismatch: {total_split_count} != {len(X)}"
    )
    assert len(y_train) + len(y_test) == len(y), (
        f"Target split count mismatch: {len(y_train) + len(y_test)} != {len(y)}"
    )
    print("Split validation passed: training + testing records equal the cleaned dataset size.")

    # Create a Linear Regression model instance.
    # Linear Regression learns a straight-line formula:
    # travel_min = (slope * distance_km) + intercept
    model = LinearRegression()

    # Train (fit) the model using only the training data (X_train and y_train).
    # X_test and y_test stay untouched so we can evaluate fairly in a later step.
    model.fit(X_train, y_train)

    # Read the learned slope (coefficient for distance_km) and intercept.
    # The slope tells us how many extra minutes are added per 1 km of distance.
    slope = model.coef_[0]
    intercept = model.intercept_

    print("\nLinear Regression training summary:")
    print("  - Model training successful")
    print(f"  - Model coefficient (slope): {slope:.6f} min/km")
    print(f"  - Model intercept:           {intercept:.6f} min")

    # Create a Random Forest Regressor model.
    # Unlike a single straight line, Random Forest builds many decision trees
    # and averages their predictions, which helps capture step-like patterns.
    # - n_estimators=50: builds 50 separate decision trees (chosen from Stage 7
    #   because 50 trees matched 100-tree accuracy with faster training).
    # - random_state=42: fixes the random sampling so results are reproducible.
    # - n_jobs=-1: uses all available CPU cores to speed up training.
    rf_model = RandomForestRegressor(
        n_estimators=50,
        random_state=42,
        n_jobs=-1
    )

    # Train (fit) the Random Forest on the same training split (X_train, y_train).
    rf_model.fit(X_train, y_train)

    print("\nRandom Forest training summary:")
    print("  - Random Forest training successful")
    print(f"  - Number of decision trees: {len(rf_model.estimators_)}")

    # ------------------------------------------------------------------
    # Stage 6: Model Evaluation (on the unseen test set X_test, y_test)
    # ------------------------------------------------------------------
    # Reference the already-trained Linear Regression model as `lr_model`.
    lr_model = model

    # Use both trained models to predict travel_min on the held-out test features.
    lr_predictions = lr_model.predict(X_test)
    rf_predictions = rf_model.predict(X_test)

    # Calculate MAE, RMSE, and R² separately for each model.
    # - MAE: average absolute prediction error in minutes (lower is better).
    # - RMSE: square root of MSE; penalizes larger errors more strongly (lower is better).
    # - R²: proportion of target variance explained by the model (closer to 1.0 is better).
    lr_mae = mean_absolute_error(y_test, lr_predictions)
    lr_rmse = float(np.sqrt(mean_squared_error(y_test, lr_predictions)))
    lr_r2 = r2_score(y_test, lr_predictions)

    rf_mae = mean_absolute_error(y_test, rf_predictions)
    rf_rmse = float(np.sqrt(mean_squared_error(y_test, rf_predictions)))
    rf_r2 = r2_score(y_test, rf_predictions)

    # Print a neatly formatted comparison table.
    print("\nModel Evaluation Comparison (Test Set):")
    header = f"{'Model':<18} | {'MAE (minutes)':>13} | {'RMSE (minutes)':>14} | {'R² Score':>10}"
    print(header)
    print("-" * len(header))
    print(f"{'Linear Regression':<18} | {lr_mae:>13.4f} | {lr_rmse:>14.4f} | {lr_r2:>10.6f}")
    print(f"{'Random Forest':<18} | {rf_mae:>13.4f} | {rf_rmse:>14.4f} | {rf_r2:>10.6f}")

    # Report which model achieved the lower error on each error metric separately,
    # without declaring an overall winner from a single metric alone.
    lower_mae_model = (
        "Linear Regression" if lr_mae < rf_mae
        else "Random Forest" if rf_mae < lr_mae
        else "Tie"
    )
    lower_rmse_model = (
        "Linear Regression" if lr_rmse < rf_rmse
        else "Random Forest" if rf_rmse < lr_rmse
        else "Tie"
    )

    print("\nMetric-by-metric error comparison:")
    print(f"  - Lower MAE (minutes):  {lower_mae_model}")
    print(f"  - Lower RMSE (minutes): {lower_rmse_model}")

    # ------------------------------------------------------------------
    # Stage 8: Save the Trained Random Forest Model using Joblib
    # ------------------------------------------------------------------
    # Joblib serializes (saves) trained Scikit-learn models to disk efficiently,
    # especially models like Random Forest that store large NumPy arrays internally.
    # Saving lets predict.py or evaluate_model.py reuse the model without retraining.
    ml_dir = Path(__file__).resolve().parent
    model_path = ml_dir / "models" / "random_forest_model.joblib"

    # Ensure the `ml/models/` directory exists before writing the file.
    model_path.parent.mkdir(parents=True, exist_ok=True)

    # Save the trained 50-tree Random Forest model to disk.
    joblib.dump(rf_model, model_path)

    print("\nModel persistence summary:")
    print("  - Model saved successfully")
    print(f"  - Exact saved model path: {model_path}")
    print(f"  - Number of decision trees saved: {len(rf_model.estimators_)}")


if __name__ == "__main__":
    main()
